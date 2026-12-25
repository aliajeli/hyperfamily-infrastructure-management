using System.Diagnostics;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Windows.Forms;

namespace HyperFamily.Launcher;

internal static class Program
{
    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        WriteIndented = true
    };

    private static string LauncherRoot => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
        "HyperFamily", "Infrastructure", "launcher");
    private static string ConfigDirectory => Path.Combine(LauncherRoot, "config");
    private static string ConfigPath => Path.Combine(ConfigDirectory, "settings.json");
    private static string PublicKeyPath => Path.Combine(LauncherRoot, "launcher-public-key.pem");
    private static string LogPath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "HyperFamily", "Logs", "launcher.log");

    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length == 1 && args[0].Equals("--self-test", StringComparison.OrdinalIgnoreCase))
            return LauncherCore.RunSelfTests();

        try
        {
            if (args.Length != 1)
                throw new InvalidOperationException("HyperFamily Launcher received an invalid launch request.");

            HandleUri(args[0]);
            return 0;
        }
        catch (Exception exception)
        {
            WriteLog("ERROR", exception.Message);
            try
            {
                MessageBox.Show(
                    exception.Message + Environment.NewLine + Environment.NewLine + "Diagnostic log: " + LogPath,
                    "HyperFamily - Application launch failed",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
            }
            catch { }
            return 1;
        }
    }

    private static void HandleUri(string value)
    {
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri) ||
            !uri.Scheme.Equals("hyperfamily-launcher", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Unsupported HyperFamily launcher address.");

        var query = ParseQuery(uri.Query);
        if (uri.Host.Equals("configure", StringComparison.OrdinalIgnoreCase))
        {
            var app = Required(query, "app");
            if (app.Equals("teamviewer-password", StringComparison.OrdinalIgnoreCase))
                ConfigureTeamViewerPassword();
            else
                ConfigureApplication(app);
            return;
        }

        if (!uri.Host.Equals("launch", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Unsupported HyperFamily launcher action.");

        var encodedTicket = Required(query, "ticket");
        var signature = Required(query, "signature");
        var ticket = LauncherCore.VerifyTicket(encodedTicket, signature, File.ReadAllText(PublicKeyPath));
        ConsumeNonce(ticket.Nonce);

        ProcessStartInfo startInfo;
        string launchDescription;
        if (ticket.App == "rdp")
        {
            var credentials = FetchLaunchCredentials(ticket.Nonce);
            RemoteDesktopCredentialStore.Save(ticket.Ip, credentials.Domain, credentials.Username, credentials.Password);
            startInfo = LauncherCore.CreateRemoteDesktopStartInfo(ticket);
            launchDescription = "Windows Remote Desktop";
        }
        else
        {
            var settings = ReadSettings();
            if (!settings.Applications.TryGetValue(ticket.App, out var application) ||
                string.IsNullOrWhiteSpace(application.Path))
                throw new InvalidOperationException(
                    ticket.App == "winbox"
                        ? "Winbox is not configured on this Windows workstation. Open Settings > Device Access > Browse for Winbox."
                        : "TeamViewer is not configured on this Windows workstation. Open Settings > Device Access > Browse for TeamViewer.");

            var executable = Path.GetFullPath(application.Path);
            var teamViewerPassword = ticket.App == "teamviewer"
                ? TeamViewerCredentialStore.GetOrCreatePassword()
                : null;
            var winboxCredentials = ticket.App == "winbox" ? FetchLaunchCredentials(ticket.Nonce) : null;
            startInfo = LauncherCore.CreateStartInfo(executable, ticket, teamViewerPassword,
                winboxCredentials?.Username, winboxCredentials?.Password);
            launchDescription = $"configured executable '{executable}'";
        }

        WriteLog("INFO", $"Launching {launchDescription} for {ticket.App}.");
        var process = Process.Start(startInfo)
            ?? throw new InvalidOperationException("Windows did not return a process handle for the requested application.");
        WriteLog("INFO", $"Started {ticket.App}; PID={process.Id}; device={ticket.DeviceId}.");
    }

    private static LaunchCredentials FetchLaunchCredentials(string nonce)
    {
        // Credentials are redeemed over loopback using a one-time 128-bit token.
        // They are deliberately not embedded in the custom-protocol URI or its
        // signed ticket, avoiding exposure in browser history and launcher args.
        using var client = new HttpClient { Timeout = TimeSpan.FromSeconds(5) };
        var endpoint = "http://127.0.0.1:4317/api/v1/device-access/launch-credentials/" + Uri.EscapeDataString(nonce);
        using var response = client.GetAsync(endpoint).GetAwaiter().GetResult();
        if (!response.IsSuccessStatusCode)
            throw new InvalidOperationException("Could not securely retrieve the assigned device credentials from the local HyperFamily service. Reopen the device and try again.");
        var json = response.Content.ReadAsStringAsync().GetAwaiter().GetResult();
        return JsonSerializer.Deserialize<LaunchCredentials>(json, Json)
            ?? throw new InvalidOperationException("The local HyperFamily service returned invalid device credential data.");
    }

    private static void ConfigureApplication(string app)
    {
        if (app is not ("winbox" or "teamviewer"))
            throw new InvalidOperationException("Only Winbox and TeamViewer can be configured here.");

        var (title, filter) = app switch
        {
            "winbox" => ("Select Winbox executable", "Windows executable (*.exe)|*.exe"),
            "teamviewer" => ("Select TeamViewer executable", "TeamViewer executable (*.exe)|*.exe"),
            _ => throw new InvalidOperationException("Unsupported application.")
        };

        Directory.CreateDirectory(ConfigDirectory);
        using var dialog = new OpenFileDialog
        {
            Title = title,
            Filter = filter,
            CheckFileExists = true,
            CheckPathExists = true,
            Multiselect = false,
            DereferenceLinks = true
        };

        if (dialog.ShowDialog() != DialogResult.OK)
        {
            WriteLog("INFO", $"Configuration cancelled for {app}.");
            return;
        }

        var selected = Path.GetFullPath(dialog.FileName);
        LauncherCore.ValidateExecutable(selected, app);
        var settings = ReadSettings();
        settings.Applications[app] = new ApplicationSetting { Path = selected };
        SaveSettings(settings);
        WriteLog("INFO", $"Configured {app} as {Path.GetFileName(selected)}.");
        MessageBox.Show(
            $"{Path.GetFileName(selected)} was configured successfully for this Windows workstation.",
            "HyperFamily - Device Access",
            MessageBoxButtons.OK,
            MessageBoxIcon.Information);
    }

    private static void ConfigureTeamViewerPassword()
    {
        using var form = new TeamViewerPasswordForm(TeamViewerCredentialStore.TryReadPassword());
        if (form.ShowDialog() != DialogResult.OK) return;
        TeamViewerCredentialStore.SavePassword(form.Password);
        WriteLog("INFO", "Updated the TeamViewer LAN password in Windows Credential Manager.");
        MessageBox.Show(
            "The TeamViewer LAN password was saved securely for this Windows user.",
            "HyperFamily - Device Access",
            MessageBoxButtons.OK,
            MessageBoxIcon.Information);
    }

    private static LauncherSettings ReadSettings()
    {
        try
        {
            if (!File.Exists(ConfigPath)) return new LauncherSettings();
            return JsonSerializer.Deserialize<LauncherSettings>(File.ReadAllText(ConfigPath), Json)
                ?? new LauncherSettings();
        }
        catch (Exception exception)
        {
            throw new InvalidOperationException("The local application settings file is invalid. Reconfigure Winbox and TeamViewer in HyperFamily.", exception);
        }
    }

    private static void SaveSettings(LauncherSettings settings)
    {
        Directory.CreateDirectory(ConfigDirectory);
        var temporary = ConfigPath + "." + Guid.NewGuid().ToString("N") + ".tmp";
        File.WriteAllText(temporary, JsonSerializer.Serialize(settings, Json), new UTF8Encoding(false));
        File.Move(temporary, ConfigPath, true);
    }

    private static void ConsumeNonce(string nonce)
    {
        var directory = Path.Combine(ConfigDirectory, "used-tickets");
        Directory.CreateDirectory(directory);
        var file = Path.Combine(directory, nonce + ".used");
        try
        {
            using var stream = new FileStream(file, FileMode.CreateNew, FileAccess.Write, FileShare.None);
            stream.WriteByte(1);
        }
        catch (IOException)
        {
            throw new InvalidOperationException("This launch request has already been used. Return to HyperFamily and try again.");
        }

        // Keep the replay cache bounded. Tickets expire after 90 seconds.
        foreach (var oldFile in Directory.EnumerateFiles(directory, "*.used"))
        {
            try
            {
                if (File.GetLastWriteTimeUtc(oldFile) < DateTime.UtcNow.AddMinutes(-10))
                    File.Delete(oldFile);
            }
            catch { }
        }
    }

    private static Dictionary<string, string> ParseQuery(string query)
    {
        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var part in query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var pair = part.Split('=', 2);
            var key = Uri.UnescapeDataString(pair[0].Replace('+', ' '));
            var value = pair.Length == 2 ? Uri.UnescapeDataString(pair[1].Replace('+', ' ')) : "";
            values[key] = value;
        }
        return values;
    }

    private static string Required(IReadOnlyDictionary<string, string> values, string key)
    {
        if (!values.TryGetValue(key, out var value) || string.IsNullOrWhiteSpace(value))
            throw new InvalidOperationException($"The launcher request is missing '{key}'.");
        return value;
    }

    private static void WriteLog(string level, string message)
    {
        try
        {
            var directory = Path.GetDirectoryName(LogPath)!;
            Directory.CreateDirectory(directory);
            if (File.Exists(LogPath) && new FileInfo(LogPath).Length > 2 * 1024 * 1024)
            {
                var rotated = LogPath + ".1";
                if (File.Exists(rotated)) File.Delete(rotated);
                File.Move(LogPath, rotated);
            }
            File.AppendAllText(LogPath, $"{DateTime.UtcNow:O} [{level}] {message}{Environment.NewLine}", new UTF8Encoding(false));
        }
        catch { }
    }
}

internal sealed class LaunchCredentials
{
    [JsonPropertyName("username")] public string Username { get; set; } = "";
    [JsonPropertyName("domain")] public string Domain { get; set; } = "";
    [JsonPropertyName("password")] public string Password { get; set; } = "";
}

internal sealed class LauncherSettings
{
    [JsonPropertyName("version")]
    public int Version { get; set; } = 1;

    [JsonPropertyName("applications")]
    public Dictionary<string, ApplicationSetting> Applications { get; set; } = new(StringComparer.OrdinalIgnoreCase);
}

internal sealed class ApplicationSetting
{
    [JsonPropertyName("path")]
    public string Path { get; set; } = "";
}

internal sealed class LaunchTicket
{
    [JsonPropertyName("version")] public int Version { get; set; }
    [JsonPropertyName("app")] public string App { get; set; } = "";
    [JsonPropertyName("deviceId")] public string DeviceId { get; set; } = "";
    [JsonPropertyName("ip")] public string Ip { get; set; } = "";
    [JsonPropertyName("port")] public int Port { get; set; }
    [JsonPropertyName("teamViewerIp")] public string TeamViewerIp { get; set; } = "";
    [JsonPropertyName("issuedAtUnix")] public long IssuedAtUnix { get; set; }
    [JsonPropertyName("nonce")] public string Nonce { get; set; } = "";
}

internal static class LauncherCore
{
    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true
    };

    public static LaunchTicket VerifyTicket(string encodedTicket, string signature, string publicKeyPem)
    {
        using var rsa = RSA.Create();
        rsa.ImportFromPem(publicKeyPem);
        var suppliedSignature = DecodeBase64Url(signature);
        if (!rsa.VerifyData(
                Encoding.UTF8.GetBytes(encodedTicket),
                suppliedSignature,
                HashAlgorithmName.SHA256,
                RSASignaturePadding.Pkcs1))
            throw new InvalidOperationException("The launch request signature is invalid. Return to HyperFamily and retry.");

        var payload = JsonSerializer.Deserialize<LaunchTicket>(DecodeBase64Url(encodedTicket), Json)
            ?? throw new InvalidOperationException("The launch request payload is empty.");
        if (payload.Version != 1 || payload.DeviceId.Length is 0 or > 80)
            throw new InvalidOperationException("The launch request has an unsupported format.");

        var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var age = now - payload.IssuedAtUnix;
        if (age < -30 || age > 90)
            throw new InvalidOperationException("The launch request has expired. Return to HyperFamily and try again.");
        if (!System.Text.RegularExpressions.Regex.IsMatch(payload.Nonce, "^[a-f0-9]{32}$"))
            throw new InvalidOperationException("The launch request nonce is invalid.");

        if (payload.App == "winbox")
        {
            if (!IPAddress.TryParse(payload.Ip, out var address) ||
                address.AddressFamily != AddressFamily.InterNetwork ||
                payload.Port is < 1 or > 65535)
                throw new InvalidOperationException("The Winbox target address or port is invalid.");
            if (!string.IsNullOrEmpty(payload.TeamViewerIp))
                throw new InvalidOperationException("The Winbox request contains unexpected parameters.");
        }
        else if (payload.App == "teamviewer")
        {
            if (!IPAddress.TryParse(payload.TeamViewerIp, out var teamViewerAddress) ||
                teamViewerAddress.AddressFamily != AddressFamily.InterNetwork)
                throw new InvalidOperationException("The TeamViewer LAN target must be a valid IPv4 address.");
            if (!string.IsNullOrEmpty(payload.Ip) || payload.Port != 0)
                throw new InvalidOperationException("The TeamViewer request contains unexpected parameters.");
        }
        else if (payload.App == "rdp")
        {
            if (!IPAddress.TryParse(payload.Ip, out var remoteAddress) ||
                remoteAddress.AddressFamily != AddressFamily.InterNetwork ||
                payload.Port is < 1 or > 65535)
                throw new InvalidOperationException("The Remote Desktop target address or port is invalid.");
            if (!string.IsNullOrEmpty(payload.TeamViewerIp))
                throw new InvalidOperationException("The Remote Desktop request contains unexpected parameters.");
        }
        else
        {
            throw new InvalidOperationException("This application is not permitted by the HyperFamily launcher.");
        }

        return payload;
    }

    public static IReadOnlyList<string> BuildArguments(LaunchTicket ticket, string? teamViewerPassword = null, string? winboxUsername = null, string? winboxPassword = null) => ticket.App switch
    {
        "winbox" when !string.IsNullOrWhiteSpace(winboxUsername) => new[] { $"{ticket.Ip}:{ticket.Port}", winboxUsername, winboxPassword ?? "" },
        "winbox" => new[] { $"{ticket.Ip}:{ticket.Port}" },
        "teamviewer" when !string.IsNullOrWhiteSpace(teamViewerPassword) =>
            new[] { "-i", ticket.TeamViewerIp, "-p", teamViewerPassword },
        "teamviewer" => throw new InvalidOperationException("The TeamViewer LAN password is not configured."),
        "rdp" => new[] { "/v:" + ticket.Ip + ":" + ticket.Port },
        _ => throw new InvalidOperationException("Unsupported application.")
    };

    public static ProcessStartInfo CreateStartInfo(string executable, LaunchTicket ticket, string? teamViewerPassword = null, string? winboxUsername = null, string? winboxPassword = null)
    {
        var exactPath = Path.GetFullPath(executable);
        ValidateExecutable(exactPath, ticket.App);
        var startInfo = new ProcessStartInfo
        {
            FileName = exactPath,
            WorkingDirectory = Path.GetDirectoryName(exactPath)!,
            UseShellExecute = false,
            CreateNoWindow = false
        };
        foreach (var argument in BuildArguments(ticket, teamViewerPassword, winboxUsername, winboxPassword))
            startInfo.ArgumentList.Add(argument);
        return startInfo;
    }

    public static ProcessStartInfo CreateRemoteDesktopStartInfo(LaunchTicket ticket)
    {
        if (ticket.App != "rdp") throw new InvalidOperationException("This is not a Remote Desktop request.");
        var executable = Path.Combine(Environment.SystemDirectory, "mstsc.exe");
        if (!File.Exists(executable)) throw new InvalidOperationException("Windows Remote Desktop (mstsc.exe) was not found on this workstation.");
        var startInfo = new ProcessStartInfo
        {
            FileName = executable,
            WorkingDirectory = Environment.SystemDirectory,
            UseShellExecute = false,
            CreateNoWindow = false
        };
        foreach (var argument in BuildArguments(ticket)) startInfo.ArgumentList.Add(argument);
        return startInfo;
    }

    public static void ValidateExecutable(string executable, string app)
    {
        if (!File.Exists(executable))
            throw new InvalidOperationException($"The configured {app} executable was not found: {executable}");

        if (app is not ("winbox" or "teamviewer"))
            throw new InvalidOperationException("Unsupported application type.");

        using var stream = new FileStream(executable, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (stream.Length < 0x100) throw new InvalidOperationException("The selected file is too small to be a valid Windows executable.");
        Span<byte> header = stackalloc byte[64];
        if (stream.Read(header) != header.Length || header[0] != (byte)'M' || header[1] != (byte)'Z')
            throw new InvalidOperationException("The selected file is not a valid Windows PE executable (missing MZ signature).");
        var peOffset = BitConverter.ToInt32(header.Slice(0x3c, 4));
        if (peOffset < 0x40 || peOffset > stream.Length - 4)
            throw new InvalidOperationException("The selected file is not a valid Windows PE executable (invalid PE header offset).");
        stream.Position = peOffset;
        Span<byte> pe = stackalloc byte[4];
        if (stream.Read(pe) != pe.Length || !pe.SequenceEqual(new byte[] { (byte)'P', (byte)'E', 0, 0 }))
            throw new InvalidOperationException("The selected file is not a valid Windows PE executable (missing PE signature).");
    }

    private static byte[] DecodeBase64Url(string value)
    {
        var normalized = value.Replace('-', '+').Replace('_', '/');
        normalized = normalized.PadRight(normalized.Length + ((4 - normalized.Length % 4) % 4), '=');
        try { return Convert.FromBase64String(normalized); }
        catch (FormatException) { throw new InvalidOperationException("The launch request encoding is invalid."); }
    }

    public static int RunSelfTests()
    {
        try
        {
            using var rsa = RSA.Create(2048);
            var publicKey = rsa.ExportSubjectPublicKeyInfoPem();
            var ticket = new LaunchTicket
            {
                Version = 1,
                App = "winbox",
                DeviceId = "router-ci",
                Ip = "192.0.2.10",
                Port = 2121,
                IssuedAtUnix = DateTimeOffset.UtcNow.ToUnixTimeSeconds(),
                Nonce = Guid.NewGuid().ToString("N")
            };
            var encoded = Encode(ticket);
            var signature = Sign(encoded, rsa);
            var verified = VerifyTicket(encoded, signature, publicKey);
            if (!BuildArguments(verified).SequenceEqual(new[] { "192.0.2.10:2121" }))
                throw new InvalidOperationException("Winbox address-only argument construction failed.");
            if (!BuildArguments(verified, null, "router-admin", "P@ss word!").SequenceEqual(new[] { "192.0.2.10:2121", "router-admin", "P@ss word!" }))
                throw new InvalidOperationException("Winbox credential argument construction failed.");

            var tampered = signature[..^1] + (signature[^1] == 'A' ? "B" : "A");
            AssertRejected(() => VerifyTicket(encoded, tampered, publicKey), "tampered signature");

            var expired = new LaunchTicket
            {
                Version = 1, App = "winbox", DeviceId = "router-ci", Ip = "192.0.2.10",
                Port = 2121, IssuedAtUnix = DateTimeOffset.UtcNow.AddMinutes(-5).ToUnixTimeSeconds(),
                Nonce = Guid.NewGuid().ToString("N")
            };
            var expiredEncoded = Encode(expired);
            var expiredSignature = Sign(expiredEncoded, rsa);
            AssertRejected(() => VerifyTicket(expiredEncoded, expiredSignature, publicKey), "expired ticket");

            var teamViewer = new LaunchTicket
            {
                Version = 1, App = "teamviewer", DeviceId = "client-ci", TeamViewerIp = "172.18.168.20",
                IssuedAtUnix = DateTimeOffset.UtcNow.ToUnixTimeSeconds(), Nonce = Guid.NewGuid().ToString("N")
            };
            if (!BuildArguments(teamViewer, "FMR@ICT").SequenceEqual(new[] { "-i", "172.18.168.20", "-p", "FMR@ICT" }))
                throw new InvalidOperationException("TeamViewer LAN argument construction failed.");

            var remoteDesktop = new LaunchTicket
            {
                Version = 1, App = "rdp", DeviceId = "server-ci", Ip = "192.0.2.11", Port = 3389,
                IssuedAtUnix = DateTimeOffset.UtcNow.ToUnixTimeSeconds(), Nonce = Guid.NewGuid().ToString("N")
            };
            if (!BuildArguments(remoteDesktop).SequenceEqual(new[] { "/v:192.0.2.11:3389" }))
                throw new InvalidOperationException("Remote Desktop argument construction failed.");
            var rdpEncoded = Encode(remoteDesktop);
            var rdpVerified = VerifyTicket(rdpEncoded, Sign(rdpEncoded, rsa), publicKey);
            if (rdpVerified.App != "rdp") throw new InvalidOperationException("Remote Desktop launch ticket verification failed.");
            remoteDesktop.Ip = "192.0.2.11 /admin";
            AssertRejected(() =>
            {
                var invalidEncoded = Encode(remoteDesktop);
                VerifyTicket(invalidEncoded, Sign(invalidEncoded, rsa), publicKey);
            }, "Remote Desktop argument injection");
            teamViewer.TeamViewerIp = "172.18.168.20 --password secret";
            AssertRejected(() =>
            {
                var invalidEncoded = Encode(teamViewer);
                VerifyTicket(invalidEncoded, Sign(invalidEncoded, rsa), publicKey);
            }, "TeamViewer IP argument injection");

            var invalidIpTicket = new LaunchTicket
            {
                Version = 1, App = "teamviewer", DeviceId = "client-ci", TeamViewerIp = "not-an-ip",
                IssuedAtUnix = DateTimeOffset.UtcNow.ToUnixTimeSeconds(), Nonce = Guid.NewGuid().ToString("N")
            };
            var invalidIpEncoded = Encode(invalidIpTicket);
            AssertRejected(() => VerifyTicket(invalidIpEncoded, Sign(invalidIpEncoded, rsa), publicKey), "invalid TeamViewer LAN IP");

            var fakeExecutable = Path.Combine(Path.GetTempPath(), "custom-router-tool.exe");
            try
            {
                var bytes = new byte[512];
                bytes[0] = (byte)'M'; bytes[1] = (byte)'Z';
                BitConverter.GetBytes(0x80).CopyTo(bytes, 0x3c);
                Encoding.ASCII.GetBytes("PE\0\0").CopyTo(bytes, 0x80);
                File.WriteAllBytes(fakeExecutable, bytes);
                ValidateExecutable(fakeExecutable, "winbox");
                var startInfo = CreateStartInfo(fakeExecutable, ticket);
                var exactSelectedPath = Path.GetFullPath(fakeExecutable);
                if (!string.Equals(startInfo.FileName, exactSelectedPath, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("The launcher did not retain the exact selected executable path.");
                if (!string.Equals(startInfo.WorkingDirectory, Path.GetDirectoryName(exactSelectedPath), StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("The launcher did not use the selected executable's working directory.");
            }
            finally
            {
                try { File.Delete(fakeExecutable); } catch { }
            }

            Console.WriteLine("HyperFamily Native Launcher self-test passed.");
            return 0;
        }
        catch (Exception exception)
        {
            Console.Error.WriteLine("HyperFamily Native Launcher self-test failed: " + exception.Message);
            return 1;
        }
    }

    private static void AssertRejected(Action action, string label)
    {
        try { action(); }
        catch (InvalidOperationException) { return; }
        throw new InvalidOperationException($"The launcher did not reject {label}.");
    }

    private static string Encode(LaunchTicket ticket) =>
        Convert.ToBase64String(JsonSerializer.SerializeToUtf8Bytes(ticket, Json))
            .TrimEnd('=').Replace('+', '-').Replace('/', '_');

    private static string Sign(string encoded, RSA rsa) =>
        Convert.ToBase64String(rsa.SignData(
            Encoding.UTF8.GetBytes(encoded),
            HashAlgorithmName.SHA256,
            RSASignaturePadding.Pkcs1))
            .TrimEnd('=').Replace('+', '-').Replace('/', '_');
}

internal sealed class TeamViewerPasswordForm : Form
{
    private readonly TextBox _password = new()
    {
        Left = 24, Top = 55, Width = 374, UseSystemPasswordChar = true, MaxLength = 512
    };
    public string Password => _password.Text;

    public TeamViewerPasswordForm(string? currentPassword)
    {
        Text = "TeamViewer LAN password";
        Width = 440;
        Height = 190;
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        MinimizeBox = false;
        Controls.Add(new Label
        {
            Left = 24, Top = 20, Width = 370, Height = 28,
            Text = "Password used by TeamViewer clients for incoming LAN sessions:"
        });
        _password.Text = currentPassword ?? "";
        Controls.Add(_password);
        var save = new Button { Text = "Save password", Left = 280, Top = 100, Width = 118 };
        var cancel = new Button { Text = "Cancel", Left = 190, Top = 100, Width = 78, DialogResult = DialogResult.Cancel };
        save.Click += (_, _) =>
        {
            if (string.IsNullOrWhiteSpace(_password.Text))
            {
                MessageBox.Show(this, "Enter a non-empty TeamViewer password.", "HyperFamily", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            DialogResult = DialogResult.OK;
        };
        Controls.Add(save);
        Controls.Add(cancel);
        AcceptButton = save;
        CancelButton = cancel;
    }
}


/// <summary>
/// Writes RDP credentials into the current Windows logon session. The password
/// never appears in the browser URI, mstsc arguments, or HyperFamily database.
/// </summary>
internal static class RemoteDesktopCredentialStore
{
    private const uint GenericCredential = 1;
    private const uint PersistSession = 1;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct NativeCredential
    {
        public uint Flags;
        public uint Type;
        [MarshalAs(UnmanagedType.LPWStr)] public string TargetName;
        [MarshalAs(UnmanagedType.LPWStr)] public string? Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint CredentialBlobSize;
        public IntPtr CredentialBlob;
        public uint Persist;
        public uint AttributeCount;
        public IntPtr Attributes;
        [MarshalAs(UnmanagedType.LPWStr)] public string? TargetAlias;
        [MarshalAs(UnmanagedType.LPWStr)] public string? UserName;
    }

    [DllImport("Advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CredWrite(ref NativeCredential credential, uint flags);

    public static void Save(string ip, string domain, string username, string password)
    {
        if (string.IsNullOrWhiteSpace(username) || string.IsNullOrEmpty(password))
            throw new InvalidOperationException("The selected device has no complete Windows username and password.");
        if (!IPAddress.TryParse(ip, out var address) || address.AddressFamily != AddressFamily.InterNetwork)
            throw new InvalidOperationException("The Remote Desktop address is invalid.");

        var bytes = Encoding.Unicode.GetBytes(password);
        var blob = Marshal.AllocHGlobal(bytes.Length);
        try
        {
            Marshal.Copy(bytes, 0, blob, bytes.Length);
            var credential = new NativeCredential
            {
                Flags = 0,
                Type = GenericCredential,
                TargetName = "TERMSRV/" + address,
                Comment = "HyperFamily Remote Desktop session credential",
                CredentialBlobSize = (uint)bytes.Length,
                CredentialBlob = blob,
                Persist = PersistSession,
                AttributeCount = 0,
                Attributes = IntPtr.Zero,
                TargetAlias = null,
                UserName = string.IsNullOrWhiteSpace(domain) ? username : domain + "\\" + username
            };
            if (!CredWrite(ref credential, 0))
                throw new InvalidOperationException("Could not register the Remote Desktop credential in Windows Credential Manager (Win32 " + Marshal.GetLastWin32Error() + ").");
        }
        finally
        {
            try
            {
                // CredWrite has copied the credential. Clear the unmanaged copy
                // as well as the managed buffer before releasing the allocation.
                var zeroes = new byte[bytes.Length];
                Marshal.Copy(zeroes, 0, blob, zeroes.Length);
                CryptographicOperations.ZeroMemory(zeroes);
            }
            finally
            {
                CryptographicOperations.ZeroMemory(bytes);
                Marshal.FreeHGlobal(blob);
            }
        }
    }
}

internal static class TeamViewerCredentialStore
{
    private const string Target = "HyperFamily.Infrastructure.TeamViewer.LAN.Password";
    private const string DefaultPassword = "FMR@ICT";
    private const uint GenericCredential = 1;
    private const uint PersistLocalMachine = 2;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct NativeCredential
    {
        public uint Flags;
        public uint Type;
        [MarshalAs(UnmanagedType.LPWStr)] public string TargetName;
        [MarshalAs(UnmanagedType.LPWStr)] public string? Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint CredentialBlobSize;
        public IntPtr CredentialBlob;
        public uint Persist;
        public uint AttributeCount;
        public IntPtr Attributes;
        [MarshalAs(UnmanagedType.LPWStr)] public string? TargetAlias;
        [MarshalAs(UnmanagedType.LPWStr)] public string? UserName;
    }

    [DllImport("Advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CredWrite(ref NativeCredential credential, uint flags);

    [DllImport("Advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CredRead(string target, uint type, uint flags, out IntPtr credentialPtr);

    [DllImport("Advapi32.dll", SetLastError = true)]
    private static extern void CredFree(IntPtr buffer);

    public static string GetOrCreatePassword()
    {
        var existing = TryReadPassword();
        if (!string.IsNullOrEmpty(existing)) return existing;
        SavePassword(DefaultPassword);
        return DefaultPassword;
    }

    public static string? TryReadPassword()
    {
        if (!CredRead(Target, GenericCredential, 0, out var pointer))
        {
            var error = Marshal.GetLastWin32Error();
            if (error == 1168) return null;
            throw new InvalidOperationException("Could not read the TeamViewer password from Windows Credential Manager (Win32 " + error + ").");
        }
        try
        {
            var credential = Marshal.PtrToStructure<NativeCredential>(pointer);
            if (credential.CredentialBlobSize > 4096) throw new InvalidOperationException("The stored TeamViewer password is invalid.");
            var bytes = new byte[checked((int)credential.CredentialBlobSize)];
            if (bytes.Length > 0) Marshal.Copy(credential.CredentialBlob, bytes, 0, bytes.Length);
            try { return Encoding.Unicode.GetString(bytes).TrimEnd('\0'); }
            finally { CryptographicOperations.ZeroMemory(bytes); }
        }
        finally { CredFree(pointer); }
    }

    public static void SavePassword(string password)
    {
        if (string.IsNullOrWhiteSpace(password) || password.Length > 512)
            throw new InvalidOperationException("The TeamViewer LAN password must contain between 1 and 512 characters.");
        var bytes = Encoding.Unicode.GetBytes(password);
        var blob = Marshal.AllocHGlobal(bytes.Length);
        try
        {
            Marshal.Copy(bytes, 0, blob, bytes.Length);
            var credential = new NativeCredential
            {
                Flags = 0, Type = GenericCredential, TargetName = Target,
                Comment = "HyperFamily TeamViewer LAN connection password",
                CredentialBlobSize = (uint)bytes.Length, CredentialBlob = blob,
                Persist = PersistLocalMachine, AttributeCount = 0, Attributes = IntPtr.Zero,
                TargetAlias = null, UserName = Environment.UserName
            };
            if (!CredWrite(ref credential, 0))
                throw new InvalidOperationException("Could not save the TeamViewer password in Windows Credential Manager (Win32 " + Marshal.GetLastWin32Error() + ").");
        }
        finally
        {
            CryptographicOperations.ZeroMemory(bytes);
            Marshal.FreeHGlobal(blob);
        }
    }
}
