# Report a security problem

In the ACE repository on GitHub, open **Security** and choose **Report a vulnerability**
if the button is available. Otherwise, [contact EZOps](https://ezops.cloud/contact)
and ask for a private channel to report an ACE security issue. Share only your contact
information and the affected version in the initial request.

Once you have a private channel, include the operating system, the release or commit,
reproduction steps using sample data, the impact and any workaround. Keep passwords,
reset links, tokens, .env files and customer data out of the report and out of public issues.

## Protect your installation

- Use the board on the local computer. Keep the ports on 127.0.0.1.
- Run the launcher as your own user. An agent can act with your local permissions.
- Protect the installation directory, its .env file, database backups and Compose logs.
  The app log can contain a password reset link.
- If you exposed a credential, revoke or rotate it and review activity with the provider.
  Preserve the installation and its data while investigating.
