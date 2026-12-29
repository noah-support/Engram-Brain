# 0012: A sign-in with a password, only for testing

**Status:** accepted, 28 December 2026

## Context

Mineness was built without passwords of its own: people use the company login. For a first test that is a hurdle, because someone must first make an application in Google Workspace or Microsoft Entra ID.

## Decision

The setup offers a test sign-in: an email address, a password, and a code of six digits that is sent to that address. It stays on until a company login is connected.

- Only addresses and domains on a list can come in, plus people whom an admin added. An address on the list also covers its plus addresses, such as `you+tom@example.com`. Domains that everybody can use, such as gmail.com, are refused.
- A new account and a forgotten password both need the code. So nobody can take the address of a colleague, which matters because Mineness matches people in Slack by that address.
- Passwords are stored with scrypt. The web server cannot read them, and only a hash of each code is stored.
- A code works once, for ten minutes, in the browser that asked for it, with five tries. Ten wrong passwords close an account for 15 minutes. An address gets at most ten codes an hour.
- Unknown addresses get the same answer as wrong passwords.
- Without a mail server, whoever runs the server makes a code there with `./mineness sign-in-code`.
- `./mineness test-people` makes three invented people: a super admin, an admin and someone without rights. It only works while there is nobody yet, so it can never add an admin to a real installation.
- Every page says that this is a test installation.
- Connecting the company login deletes all passwords and signs those people out. Their accounts and rights stay.

## Price

- People who leave the company keep their account until an admin or the directory blocks it. That is the main reason not to use this with real data.
- Whoever runs the server can sign in as anyone. With a mail server too, because that person can read the database anyway.
- Anyone can use up the codes or the wrong tries of a known address, and so keep that person out for a while.
