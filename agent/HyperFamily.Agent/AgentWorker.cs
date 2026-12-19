using System.Net.Http.Headers;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace HyperFamily.Agent;

/// <summary>
/// The HyperFamily endpoint agent.
///
/// Installed on client computers and POS terminals only — never on the central
/// application server. It is a Windows Service with automatic startup that
/// does exactly three things, all of them passive:
///
///   1. enroll once with an operator-issued token and keep its identity,
///   2. heartbeat so the central application knows it is alive and which
///      version it runs,
///   3. answer work the central application explicitly requests, from a fixed
///      whitelist (diagnostics, update check).
///
/// It never scans the network, never schedules its own jobs, never talks to
/// the internet — only to the configured central URL — and it never logs a
/// password or a bearer token. Administrative accounts for the GIG and OKCS
/// domains are read from the configuration and selected by the machine's own
/// domain; their secrets are stored DPAPI-protected and are never decrypted
/// unless a future request kind explicitly needs them.
/// </summary>
public sealed class AgentWorker : BackgroundService
{
    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    // Bound to this application so a state file copied from another product is not readable.
    private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("HyperFamily.Agent.v1");

    private readonly ILogger<AgentWorker> _log;
    private HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(10) };

    private AgentConfig _config = AgentConfig.Load();
    private string? _agentId;
    private string? _agentToken;
    private string _centralVersion = "";
    private bool _updateAvailable;

    public AgentWorker(ILogger<AgentWorker> log) => _log = log;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        _config = AgentConfig.Load();
        if (string.IsNullOrWhiteSpace(_config.CentralUrl))
        {
            _log.LogError("agent-config.json has no centralUrl; the agent has nothing to talk to and will not start enrolling.");
            return;
        }
        _http.BaseAddress = new Uri(_config.CentralUrl.TrimEnd('/') + "/");

        if (!LoadState())
        {
            if (!await EnrollAsync(stoppingToken)) return;
        }

        var heartbeat = TimeSpan.FromSeconds(Math.Clamp(_config.HeartbeatSeconds, 10, 3600));
        var poll = TimeSpan.FromSeconds(Math.Clamp(_config.PollSeconds, 10, 3600));
        _log.LogInformation("Agent {AgentId} running against {Central} (heartbeat {Heartbeat}s, poll {Poll}s).",
            _agentId, _config.CentralUrl, heartbeat.TotalSeconds, poll.TotalSeconds);

        var nextHeartbeat = DateTime.UtcNow;
        var nextPoll = DateTime.UtcNow;
        while (!stoppingToken.IsCancellationRequested)
        {
            var now = DateTime.UtcNow;
            if (now >= nextHeartbeat)
            {
                nextHeartbeat = now + heartbeat;
                await HeartbeatAsync(stoppingToken);
            }
            if (now >= nextPoll)
            {
                nextPoll = now + poll;
                await PollOnceAsync(stoppingToken);
            }
            try { await Task.Delay(TimeSpan.FromSeconds(2), stoppingToken); }
            catch (OperationCanceledException) { break; }
        }
    }

    /* ------------------------------------------------------------- identity */

    private string StatePath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
        "HyperFamily", "Agent", "agent-state.json");

    private bool LoadState()
    {
        try
        {
            if (!File.Exists(StatePath)) return false;
            var state = JsonSerializer.Deserialize<AgentState>(File.ReadAllText(StatePath), Json);
            if (state is null || string.IsNullOrEmpty(state.AgentId) || string.IsNullOrEmpty(state.TokenDpapi)) return false;
            _agentId = state.AgentId;
            _agentToken = Encoding.UTF8.GetString(ProtectedData.Unprotect(
                Convert.FromBase64String(state.TokenDpapi), Entropy, DataProtectionScope.LocalMachine));
            return true;
        }
        catch (Exception ex)
        {
            _log.LogWarning("Stored agent identity could not be read ({Reason}); re-enrollment is required.", ex.GetType().Name);
            return false;
        }
    }

    private void SaveState()
    {
        var directory = Path.GetDirectoryName(StatePath)!;
        Directory.CreateDirectory(directory);
        var protectedToken = Convert.ToBase64String(ProtectedData.Protect(
            Encoding.UTF8.GetBytes(_agentToken ?? ""), Entropy, DataProtectionScope.LocalMachine));
        var state = new AgentState { AgentId = _agentId ?? "", TokenDpapi = protectedToken };
        File.WriteAllText(StatePath, JsonSerializer.Serialize(state, Json));
    }

    private async Task<bool> EnrollAsync(CancellationToken token)
    {
        if (string.IsNullOrWhiteSpace(_config.EnrollmentToken))
        {
            _log.LogError("No enrollment token is configured. Create one in Settings → Agents and put it in agent-config.json.");
            return false;
        }
        var payload = new
        {
            token = _config.EnrollmentToken,
            hostname = Environment.MachineName,
            agentVersion = AgentVersion,
            osVersion = Environment.OSVersion.VersionString,
            domain = Environment.UserDomainName,
        };
        try
        {
            using var response = await _http.PostAsync("api/v1/agents/enroll",
                new StringContent(JsonSerializer.Serialize(payload, Json), Encoding.UTF8, "application/json"), token);
            if (!response.IsSuccessStatusCode)
            {
                _log.LogError("Enrollment was refused with HTTP {Status}. The token may be expired or revoked; create a new one in Settings → Agents.",
                    (int)response.StatusCode);
                return false;
            }
            var body = JsonSerializer.Deserialize<EnrollResponse>(await response.Content.ReadAsStringAsync(token), Json);
            if (body is null || string.IsNullOrEmpty(body.AgentId) || string.IsNullOrEmpty(body.AgentToken))
            {
                _log.LogError("Enrollment answered without an agent identity.");
                return false;
            }
            _agentId = body.AgentId;
            _agentToken = body.AgentToken;
            _centralVersion = body.CentralVersion ?? "";
            SaveState();
            _log.LogInformation("Enrolled as {AgentId} for {Host}.", _agentId, Environment.MachineName);
            return true;
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException)
        {
            _log.LogError("Enrollment could not reach the central application at {Central}: {Reason}",
                _config.CentralUrl, ex.Message);
            return false;
        }
    }

    /* ------------------------------------------------------------- heartbeat */

    private async Task HeartbeatAsync(CancellationToken token)
    {
        var payload = new { agentVersion = AgentVersion, osVersion = Environment.OSVersion.VersionString, domain = Environment.UserDomainName };
        try
        {
            using var response = await SendAsync("POST", $"api/v1/agents/{_agentId}/heartbeat", payload, token);
            if (response is null) return;
            if (response.StatusCode == System.Net.HttpStatusCode.Unauthorized)
            {
                _log.LogError("The central application no longer accepts this agent's token; re-enrollment is required.");
                return;
            }
            if (!response.IsSuccessStatusCode) return;
            var body = JsonSerializer.Deserialize<HeartbeatResponse>(await response.Content.ReadAsStringAsync(token), Json);
            if (body is null) return;
            var wasAvailable = _updateAvailable;
            _centralVersion = body.CentralVersion ?? _centralVersion;
            _updateAvailable = body.UpdateAvailable;
            if (_updateAvailable && !wasAvailable)
            {
                _log.LogInformation("The central application reports version {Central}; this agent runs {Agent}. Update availability is flagged for the operator.",
                    _centralVersion, AgentVersion);
            }
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException)
        {
            _log.LogWarning("Heartbeat failed: {Reason}", ex.Message);
        }
    }

    /* ----------------------------------------------------------------- work */

    private async Task PollOnceAsync(CancellationToken token)
    {
        try
        {
            using var list = await SendAsync("GET", $"api/v1/agents/{_agentId}/requests", null, token);
            if (list is null || !list.IsSuccessStatusCode) return;
            var requests = JsonSerializer.Deserialize<List<AgentRequest>>(await list.Content.ReadAsStringAsync(token), Json);
            if (requests is null || requests.Count == 0) return;

            foreach (var request in requests)
            {
                if (token.IsCancellationRequested) return;
                var result = Handle(request.Kind);
                if (result is null) continue;
                using var answer = await SendAsync("POST", $"api/v1/agents/{_agentId}/requests/{request.Id}/result",
                    new { result }, token);
                if (answer is { IsSuccessStatusCode: true })
                    _log.LogInformation("Answered {Kind} for the central application.", request.Kind);
            }
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException)
        {
            _log.LogWarning("Request poll failed: {Reason}", ex.Message);
        }
    }

    /// <summary>
    /// The whitelist. Anything not named here is not answered, so a compromised
    /// or mistaken central request can never become work on this machine.
    /// </summary>
    private object? Handle(string kind) => kind switch
    {
        "collect-diagnostics" => new
        {
            machineName = Environment.MachineName,
            osVersion = Environment.OSVersion.VersionString,
            domain = Environment.UserDomainName,
            environment = Agents.DomainEnvironment(Environment.UserDomainName),
            administrativeAccount = Agents.SelectAdministrativeAccount(Environment.UserDomainName, _config),
            agentVersion = AgentVersion,
            centralVersion = _centralVersion,
            updateAvailable = _updateAvailable,
            freeSpaceGb = FreeSpaceGb(),
            processUptimeSeconds = (int)(DateTime.UtcNow - ProcessStart).TotalSeconds,
            reportedAt = DateTime.UtcNow.ToString("o"),
        },
        "check-update" => new
        {
            agentVersion = AgentVersion,
            centralVersion = _centralVersion,
            updateAvailable = _updateAvailable,
            reportedAt = DateTime.UtcNow.ToString("o"),
        },
        _ => null,
    };

    private static double? FreeSpaceGb()
    {
        try
        {
            var root = Path.GetPathRoot(AppContext.BaseDirectory);
            if (string.IsNullOrEmpty(root)) return null;
            var drive = new DriveInfo(root);
            return Math.Round(drive.AvailableFreeSpace / 1024d / 1024d / 1024d, 1);
        }
        catch { return null; }
    }

    private static readonly DateTime ProcessStart = DateTime.UtcNow;

    private static string AgentVersion =>
        Assembly.GetEntryAssembly()?.GetName().Version?.ToString(3) ?? "0.0.0";

    private async Task<HttpResponseMessage?> SendAsync(string method, string path, object? payload, CancellationToken token)
    {
        using var request = new HttpRequestMessage(new HttpMethod(method), path);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _agentToken);
        if (payload is not null)
            request.Content = new StringContent(JsonSerializer.Serialize(payload, Json), Encoding.UTF8, "application/json");
        try
        {
            return await _http.SendAsync(request, token);
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
        {
            _log.LogWarning("{Method} {Path} failed: {Reason}", method, path, ex.Message);
            return null;
        }
    }

    private sealed class AgentState
    {
        [JsonPropertyName("agentId")] public string AgentId { get; set; } = "";
        [JsonPropertyName("tokenDpapi")] public string TokenDpapi { get; set; } = "";
    }

    private sealed class EnrollResponse
    {
        [JsonPropertyName("agentId")] public string? AgentId { get; set; }
        [JsonPropertyName("agentToken")] public string? AgentToken { get; set; }
        [JsonPropertyName("centralVersion")] public string? CentralVersion { get; set; }
    }

    private sealed class HeartbeatResponse
    {
        [JsonPropertyName("centralVersion")] public string? CentralVersion { get; set; }
        [JsonPropertyName("updateAvailable")] public bool UpdateAvailable { get; set; }
    }

    private sealed class AgentRequest
    {
        [JsonPropertyName("id")] public string Id { get; set; } = "";
        [JsonPropertyName("kind")] public string Kind { get; set; } = "";
    }
}

/// <summary>agent-config.json, loaded once beside the executable.</summary>
public sealed class AgentConfig
{
    [JsonPropertyName("centralUrl")] public string CentralUrl { get; set; } = "http://127.0.0.1:4317";
    [JsonPropertyName("enrollmentToken")] public string EnrollmentToken { get; set; } = "";
    [JsonPropertyName("heartbeatSeconds")] public int HeartbeatSeconds { get; set; } = 30;
    [JsonPropertyName("pollSeconds")] public int PollSeconds { get; set; } = 15;
    [JsonPropertyName("administrativeAccounts")]
    public Dictionary<string, AdministrativeAccount> AdministrativeAccounts { get; set; } = new();

    public static AgentConfig Load()
    {
        try
        {
            var path = Path.Combine(AppContext.BaseDirectory, "agent-config.json");
            if (!File.Exists(path)) return new AgentConfig();
            return JsonSerializer.Deserialize<AgentConfig>(File.ReadAllText(path),
                new JsonSerializerOptions { PropertyNameCaseInsensitive = true }) ?? new AgentConfig();
        }
        catch { return new AgentConfig(); }
    }
}

public sealed class AdministrativeAccount
{
    [JsonPropertyName("username")] public string Username { get; set; } = "";
    /// <summary>DPAPI (LocalMachine) protected password, base64. Never logged, never sent.</summary>
    [JsonPropertyName("passwordDpapi")] public string PasswordDpapi { get; set; } = "";
}

/// <summary>
/// Domain selection shared with the central application's expectations: the
/// machine's own domain decides which configured administrative account
/// applies. GIG and OKCS are separate directories with no assumed trust, so a
/// machine in one domain can never select the other domain's account.
/// </summary>
public static class Agents
{
    public static string DomainEnvironment(string domain)
    {
        var label = (domain ?? "").Trim().ToUpperInvariant().Split('.')[0].TrimEnd('+');
        return label switch { "GIG" => "gig", "OKCS" => "okcs", _ => "" };
    }

    public static string SelectAdministrativeAccount(string domain, AgentConfig config)
    {
        var environment = DomainEnvironment(domain);
        if (environment.Length == 0) return "";
        var key = environment == "gig" ? "GIG" : "OKCS";
        return config.AdministrativeAccounts.TryGetValue(key, out var account) ? account.Username : "";
    }
}
