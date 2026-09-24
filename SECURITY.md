# Security

Report vulnerabilities privately through [GitHub Security Advisories](https://github.com/broken-branch/theoria/security/advisories/new). Do not include credentials, personal data, or exploit details in a public issue.

Security-sensitive areas include the loopback server's session cookie, its one-time `/open/<code>` URL, and the request `Origin` check. Provider keys are read only from the environment variable named by a role's `apiKeyEnv`; those variable names are stripped from every CLI child process.

Please include the affected version or commit, the impact, and reproduction steps in your report.
