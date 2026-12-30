# Contributing

Use Node.js 24, Git and Python 3.14 for the Windows test environment. Run `npm ci` and `npm test`. The tests open isolated Electron windows and temporary projects. Keep your desktop session available during UI tests. Use fixtures for external providers and synthetic data for model tests.

Add tests for changes to permissions, streaming, retries and file handling. Document new commands in the README. For performance claims, record setup time, context size, prompt and output token counts, model precision, tool permissions, cache settings and completed tasks. Keep changes focused and avoid committing local data, credentials, model files, build outputs or dependency directories.

For sensitive reports see [SECURITY.md](SECURITY.md).
