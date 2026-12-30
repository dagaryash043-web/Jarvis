# Security

Run Jarvis as a standard user. Start with Ask each step and grant access only to projects you trust. Inspect tool requests and proposed changes. Terminal commands, external tools, browser automation, desktop controls and connected services can take actions using your account. Content from a file or website can be misleading. Keep unattended approvals and remote access off unless you understand their scope.

A local model keeps inference on the configured host. Online plugins, search, cloud providers and connected agents can send selected content to other services. Keep the data directory, tokens, settings, profiles, personal chats, model weights, logs and signing material private. Avoid exposing Jarvis or its model server directly to the internet.

## Credential protection

The desktop app uses Electron safeStorage with the OS keychain. Linux requires a supported secret service or wallet. Jarvis refuses plaintext fallback. On Windows, use the same Windows account for upgrades. This protection cannot stop a program running as you from using your unlocked credentials.

Local data stays outside the release. On startup, Jarvis upgrades old credential files in place, including credentials for disabled gateways and MCP servers. Keep a private, encrypted backup before upgrading. If the keychain is locked or a file is unreadable, restore access and retry with the original profile. Never send data files with an issue report. Change any keys previously shared in plaintext. Keep credentials in the dedicated secret fields and out of URLs, command arguments and prompts.

## Reporting

Report vulnerabilities through GitHub's private reporting channel if enabled, or contact the repository owner privately. If you cannot find a private channel, request one without posting sensitive details. Share the revision and a minimal synthetic example. Omit live credentials, personal paths, screenshots and real chat content.
