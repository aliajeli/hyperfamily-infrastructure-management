using HyperFamily.Service;

var builder = Host.CreateApplicationBuilder(args);
builder.Services.AddWindowsService(options =>
{
    options.ServiceName = "HyperFamily Infrastructure";
});
builder.Services.AddHostedService<BackendWorker>();

await builder.Build().RunAsync();
