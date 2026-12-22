# Turning on "Sign in with Wikimedia"

For the maintainer of the Toolforge tool `interactive-svg`. Until this is done, `publish.html`
says that signing in is not available, and authors can still prepare and download their file.

Never put the client secret in the repository, an issue, a chat or a command line: the checkout is
the web root of two web servers, and command lines are visible to other users of the bastion.

## Before you start

The publisher shares its origin with the gallery, whose scripts come from `tools-static.wmflabs.org`.
Whoever could change this tool's files there could act for a signed-in author. Those files belong to
this tool alone, but a second Toolforge tool (say `interactive-svg-publish`) that serves only
`publish.html`, `assets/` and `api/` would separate the two completely, and is the safer choice.
Create it at <https://toolsadmin.wikimedia.org/>, and use its name in the callback address below.

## 1. Run the backend tests on Toolforge

They use a fake network: no wiki, account or secret is involved.

```sh
ssh login.toolforge.org
become interactive-svg
toolforge webservice php8.2 shell
php ~/www/static/test/api/run.php      # expect "N passed, 0 failed"
cd ~/www/static && bash test/api/web.sh     # expect "all passed"
for f in ~/www/static/api/*.php ~/www/static/api/lib/*.php; do php -l "$f"; done
exit
```

Do not continue if anything fails. The code was written without PHP at hand.

## 2. Keep internals from being served

Nothing in the checkout is secret, and the config and sessions live outside it. The live site has
had this file since 2026-12-22. For a new install, put this in `/data/project/interactive-svg/.lighttpd.conf` (create the file if needed):

```
$HTTP["url"] =~ "^/(v[0-9]+/)*(\.|api/\.|api/lib/|test/api/)" {
  url.access-deny = ( "" )
}
# Toolforge's proxy answers 503 when it reuses a connection this server is just closing.
server.max-keep-alive-requests = 0
```

The `v[0-9]+/` part covers the versioned asset link, which would otherwise expose the same files.
The last setting took 503 answers from 3 in 60 requests to 0 in 300 on 2026-12-22.

Then `toolforge webservice php8.2 restart`, wait for the old pod to stop, and check that the site works and that
`https://interactive-svg.toolforge.org/.git/config` answers 403.

## 3. Register the OAuth 2 client

Signed in to your own account, open
<https://meta.wikimedia.org/wiki/Special:OAuthConsumerRegistration/propose/oauth2> and fill in:

| Field | Value |
| --- | --- |
| Application name | `Interactive SVG publisher` |
| Application description | Authors publish their own interactive SVG to Commons from their own account. |
| Application type | Authorization code (not "Owner-only" or "Client credentials") |
| OAuth "callback" URL | `https://interactive-svg.toolforge.org/api/callback.php` (matched exactly) |
| Client is confidential | ticked |
| Allowed OAuth2 grant types, if shown | Authorization code, Refresh token |
| Applicable project | All projects, so that step 5 can use Test Wikipedia |
| Types of grants being requested | Request authorization for specific permissions |
| Applicable grants | **Edit existing pages** (`editpage`) and **Upload new files** (`uploadfile`), besides the basic rights that are always included |

Both grants are needed: MediaWiki's upload code checks the `edit` right, then `upload`. Do not ask
for more, such as "Upload, replace, and move files". Grants cannot be changed later; a new version of
the client has to be proposed.

The page then shows the *client application key* and *client application secret* once. You can use
the client with your own account at once. Labels on the form may differ slightly from these. Other accounts can only after an OAuth administrator has
approved it.

## 4. Write the config

The file must be `/data/project/interactive-svg/publisher-config.json`, with mode 0600. The site
refuses it when others can read it or when it is inside the web root. The editor keeps the secret
off the command line:

```sh
become interactive-svg
cd /data/project/interactive-svg
install -m 0600 www/static/docs/publisher-config.example.json publisher-config.json
nano publisher-config.json      # replace the two placeholders
ls -l publisher-config.json     # expect -rw------- and the tool as the owner
```

- `client_id`: the client application key. `client_secret`: the client application secret.
- `api_url`: where files go. The example says `https://test.wikipedia.org/w/api.php`, for step 5.
  Without this line, files go to Commons.

Sign-in sessions, which hold the authors' tokens, are kept in
`/data/project/interactive-svg/publisher-sessions/`, which the site creates with mode 0700.
A different config path can be set with the environment variable `INTERACTIVE_SVG_CONFIG`; the
sessions directory is always next to the config file. No restart is needed after a change.

## 5. Test on Test Wikipedia, then switch to Commons

With `api_url` on Test Wikipedia:

1. <https://interactive-svg.toolforge.org/api/session.php> answers `"configured":true`. If not, the
   reason is in `~/error.log` (never the values).
2. On `publish.html`, choose a file, then sign in. You come back to the page with your file and
   user name on it.
3. In the browser's developer tools, the cookie `__Host-isvg-publisher` is Secure, HttpOnly and
   SameSite=Lax. `ls -ld ~/publisher-sessions` shows `drwx------`.
4. "Check with Commons" reports no error. Nothing new is in your uploads on Test Wikipedia.
5. "Publish on Commons" gives a link to a page on Test Wikipedia. Its description, licence,
   author and categories are right. (Templates that exist only on Commons may show as red links.)
6. Check the same file again: the page shows the duplicate warning and offers no publishing.
7. Sign out, and reload: you are signed out.

Then remove the `api_url` line. The next publication is a real, permanent upload to Commons, so
make it a drawing of your own that belongs there. Ask for the client's approval once this works.

## If something leaks or misbehaves

- Turn signing in off at once: `mv publisher-config.json publisher-config.json.off`. The rest of the
  site keeps working. `rm -rf publisher-sessions` signs everybody out.
- Reset the secret on `Special:OAuthConsumerRegistration` on Meta-Wiki, and write the new one as in
  step 4.
- Authors can withdraw access themselves at
  <https://meta.wikimedia.org/wiki/Special:OAuthManageMyGrants>.
