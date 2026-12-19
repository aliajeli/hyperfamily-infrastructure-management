using HyperFamily.Agent;

var builder = Host.CreateApplicationBuilder(args);
builder.Services.AddWindowsService(options =>
{
    options.ServiceName = "HyperFamily Endpoint Agent";
});
builder.Services.AddHostedService<AgentWorker>();

await builder.Build().RunAsync();
