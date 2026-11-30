using System.Diagnostics;

namespace HyperFamily.Service;

public sealed class BackendWorker(ILogger<BackendWorker> logger) : BackgroundService
{
    private static readonly TimeSpan GracefulStopTimeout = TimeSpan.FromSeconds(15);
    private readonly string _root = AppContext.BaseDirectory;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var nodePath = Path.Combine(_root, "runtime", "node.exe");
        var backendPath = Path.Combine(_root, "backend-dist", "main.js");
        var webRoot = Path.Combine(_root, "wwwroot");
        var migrations = Path.Combine(_root, "backend", "db", "migrations");

        if (!File.Exists(nodePath))
            throw new FileNotFoundException("Bundled Node.js runtime was not found.", nodePath);
        if (!File.Exists(backendPath))
            throw new FileNotFoundException("Compiled backend entry point was not found.", backendPath);
        if (!File.Exists(Path.Combine(webRoot, "index.html")))
            throw new FileNotFoundException("Built web application was not found.", webRoot);
        if (!File.Exists(Path.Combine(migrations, "0001_core.sql")))
            throw new FileNotFoundException("Database migration files were not found.", migrations);

        var dataDirectory = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
            "HyperFamily",
            "Infrastructure");
        Directory.CreateDirectory(dataDirectory);

        var restartDelay = TimeSpan.FromSeconds(3);
        while (!stoppingToken.IsCancellationRequested)
        {
            using var process = new Process
            {
                StartInfo = new ProcessStartInfo
                {
                    FileName = nodePath,
                    Arguments = $"\"{backendPath}\"",
                    WorkingDirectory = _root,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardInput = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                }
            };

            process.StartInfo.Environment["NODE_ENV"] = "production";
            process.StartInfo.Environment["HYPERFAMILY_SERVICE_MODE"] = "1";
            process.StartInfo.Environment["HYPERFAMILY_HOST"] = "127.0.0.1";
            process.StartInfo.Environment["HYPERFAMILY_PORT"] = "4317";
            process.StartInfo.Environment["HYPERFAMILY_WEB_ROOT"] = webRoot;
            process.StartInfo.Environment["HYPERFAMILY_MIGRATIONS_DIR"] = migrations;
            process.StartInfo.Environment["HYPERFAMILY_DATABASE_PATH"] = Path.Combine(dataDirectory, "hyperfamily-web.sqlite");
            // HTTP and non-secure cookies are restricted to loopback until local TLS and LAN gates are implemented.
            process.StartInfo.Environment["HYPERFAMILY_COOKIE_SECURE"] = "false";

            try
            {
                if (!process.Start())
                    throw new InvalidOperationException("The backend process could not be started.");

                logger.LogInformation("Backend process started (PID {ProcessId}).", process.Id);
                var stdout = PumpOutputAsync(process.StandardOutput, "stdout");
                var stderr = PumpOutputAsync(process.StandardError, "stderr");

                try
                {
                    await process.WaitForExitAsync(stoppingToken);
                }
                catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
                {
                    try
                    {
                        process.StandardInput.Close();
                        await process.WaitForExitAsync().WaitAsync(GracefulStopTimeout);
                    }
                    catch (TimeoutException)
                    {
                        logger.LogWarning("Backend did not stop gracefully; terminating its process tree.");
                        process.Kill(entireProcessTree: true);
                        await process.WaitForExitAsync();
                    }
                }

                await Task.WhenAll(stdout, stderr);
                if (stoppingToken.IsCancellationRequested)
                    break;

                logger.LogWarning("Backend exited with code {ExitCode}; restarting in {DelaySeconds}s.",
                    process.ExitCode, restartDelay.TotalSeconds);
            }
            catch (Exception exception) when (!stoppingToken.IsCancellationRequested)
            {
                logger.LogError(exception, "Backend process failed; retrying in {DelaySeconds}s.",
                    restartDelay.TotalSeconds);
            }

            try
            {
                await Task.Delay(restartDelay, stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }

            restartDelay = TimeSpan.FromSeconds(Math.Min(restartDelay.TotalSeconds * 2, 60));
        }

        logger.LogInformation("HyperFamily backend service is stopping.");
    }

    private async Task PumpOutputAsync(StreamReader reader, string stream)
    {
        while (await reader.ReadLineAsync() is { } line)
            logger.LogInformation("Backend {Stream}: {Message}", stream, line);
    }
}
