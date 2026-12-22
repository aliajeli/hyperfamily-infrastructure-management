using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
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
            ConfigureApplication(Required(query, "app"));
            return;
        }

        if (!uri.Host.Equals("launch", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Unsupported HyperFamily launcher action.");

        var encodedTicket = Required(query, "ticket");
        var signature = Required(query, "signature");
        var ticket = LauncherCore.VerifyTicket(encodedTicket, signature, File.ReadAllText(PublicKeyPath));
        ConsumeNonce(ticket.Nonce);

        var settings = ReadSettings();
        if (!settings.Applications.TryGetValue(ticket.App, out var application) ||
            string.IsNullOrWhiteSpace(application.Path))
            throw new InvalidOperationException(
                ticket.App == "winbox"
                    ? "Winbox is not configured on this Windows workstation. Open Settings > Device Access > Browse for Winbox."
                    : "TeamViewer is not configured on this Windows workstation. Open Settings > Device Access > Browse for TeamViewer.");

        var executable = Path.GetFullPath(application.Path);
        LauncherCore.ValidateExecutable(executable, ticket.App);
        var startInfo = new ProcessStartInfo
        {
            FileName = executable,
            WorkingDirectory = Path.GetDirectoryName(executable)!,
            UseShellExecute = false,
            CreateNoWindow = false
        };
        foreach (var argument in LauncherCore.BuildArguments(ticket))
            startInfo.ArgumentList.Add(argument);

        var process = Process.Start(startInfo)
            ?? throw new InvalidOperationException("Windows did not return a process handle for the requested application.");
        WriteLog("INFO", $"Started {ticket.App}; PID={process.Id}; device={ticket.DeviceId}.");
    }

    private static void ConfigureApplication(string app)
    {
        if (app is not ("winbox" or "teamviewer"))
            throw new InvalidOperationException("Only Winbox and TeamViewer can be configured here.");

        var (title, filter, expectedName) = app switch
        {
            "winbox" => ("Select Winbox executable", "Winbox executable|winbox.exe;winbox64.exe", "winbox"),
            "teamviewer" => ("Select TeamViewer executable", "TeamViewer full client|TeamViewer.exe", "teamviewer"),
            _ => throw new InvalidOperationException("Unsupported application.")
        };

        Directory.CreateDirectory(ConfigDirectory);
        using var dialog = new OpenFileDialog
        {
            Title = title,
            Filter = filter + "|Windows executable (*.exe)|*.exe",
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
        LauncherCore.ValidateExecutable(selected, expectedName);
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
    [JsonPropertyName("teamViewerId")] public string TeamViewerId { get; set; } = "";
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
            if (!string.IsNullOrEmpty(payload.TeamViewerId))
                throw new InvalidOperationException("The Winbox request contains unexpected parameters.");
        }
        else if (payload.App == "teamviewer")
        {
            if (!System.Text.RegularExpressions.Regex.IsMatch(payload.TeamViewerId, "^[0-9]{6,20}$"))
                throw new InvalidOperationException("The TeamViewer partner ID is invalid.");
            if (!string.IsNullOrEmpty(payload.Ip) || payload.Port != 0)
                throw new InvalidOperationException("The TeamViewer request contains unexpected parameters.");
        }
        else
        {
            throw new InvalidOperationException("This application is not permitted by the HyperFamily launcher.");
        }

        return payload;
    }

    public static IReadOnlyList<string> BuildArguments(LaunchTicket ticket) => ticket.App switch
    {
        "winbox" => new[] { $"{ticket.Ip}:{ticket.Port}" },
        "teamviewer" => new[] { "-i", ticket.TeamViewerId },
        _ => throw new InvalidOperationException("Unsupported application.")
    };

    public static void ValidateExecutable(string executable, string app)
    {
        if (!File.Exists(executable))
            throw new InvalidOperationException($"The configured {app} executable was not found: {executable}");

        var name = Path.GetFileName(executable);
        var validName = app switch
        {
            "winbox" => name.Equals("winbox.exe", StringComparison.OrdinalIgnoreCase) ||
                        name.Equals("winbox64.exe", StringComparison.OrdinalIgnoreCase),
            "teamviewer" => name.Equals("TeamViewer.exe", StringComparison.OrdinalIgnoreCase),
            _ => false
        };
        if (!validName) throw new InvalidOperationException($"The selected file is not a supported {app} executable.");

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
                throw new InvalidOperationException("Winbox argument construction failed.");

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
                Version = 1, App = "teamviewer", DeviceId = "client-ci", TeamViewerId = "123456789",
                IssuedAtUnix = DateTimeOffset.UtcNow.ToUnixTimeSeconds(), Nonce = Guid.NewGuid().ToString("N")
            };
            if (!BuildArguments(teamViewer).SequenceEqual(new[] { "-i", "123456789" }))
                throw new InvalidOperationException("TeamViewer argument construction failed.");
            teamViewer.TeamViewerId = "123456789 --password secret";
            AssertRejected(() =>
            {
                var invalidEncoded = Encode(teamViewer);
                VerifyTicket(invalidEncoded, Sign(invalidEncoded, rsa), publicKey);
            }, "TeamViewer argument injection");

            var fakeExecutable = Path.Combine(Path.GetTempPath(), "winbox64.exe");
            try
            {
                var bytes = new byte[512];
                bytes[0] = (byte)'M'; bytes[1] = (byte)'Z';
                BitConverter.GetBytes(0x80).CopyTo(bytes, 0x3c);
                Encoding.ASCII.GetBytes("PE\0\0").CopyTo(bytes, 0x80);
                File.WriteAllBytes(fakeExecutable, bytes);
                ValidateExecutable(fakeExecutable, "winbox");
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
