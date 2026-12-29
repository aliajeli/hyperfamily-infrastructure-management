# Retired: external Guacamole deployment

This guide is kept only as migration history. The external Apache Guacamole integration has been retired and is removed from the Remote Desktop workflow.

HyperFamily now uses its built-in IronRDP WebAssembly client and an authenticated RDCleanPath gateway hosted by the existing Windows Service backend. No Guacamole URL, JSON shared secret, Linux host, Docker, Tomcat or external gateway configuration is required.

See Built-in RDP Remote Desktop (IN-APP-RDP.md) for the current architecture, requirements, security model and supported scope.

Existing databases run migration 0040_remove_guacamole_settings, which removes the obsolete Guacamole settings table. Saved Credential Manager entries remain intact.
