#!/bin/bash
# The session, cookie and upload code of api/, over HTTP, with PHP's built-in server.
# Contacts no wiki and needs no real credentials. From the repository root, with PHP 8.2:
#   bash test/api/web.sh
set -u
T=$(mktemp -d); chmod 700 "$T"
trap 'kill $SERVER 2>/dev/null; rm -rf "$T"' EXIT
export INTERACTIVE_SVG_CONFIG="$T/config.json"
echo '{"client_id":"test-client","client_secret":"test-secret"}' > "$T/config.json"; chmod 600 "$T/config.json"
PORT=${1:-8871}; B=http://127.0.0.1:$PORT/api
php -d upload_max_filesize=11M -d post_max_size=12M -S 127.0.0.1:$PORT -t . >"$T/server.log" 2>&1 & SERVER=$!
for _ in $(seq 50); do curl -s -o /dev/null $B/session.php && break; sleep .1; done
FAILED=0
check() { # name, expected pattern, actual
  if grep -qE -- "$2" <<<"$3"; then echo "ok    $1"; else echo "FAIL  $1"; echo "      wanted: $2"; echo "      got: $3"; FAILED=1; fi
}
files() { ls "$T/publisher-sessions" 2>/dev/null | wc -l | tr -d ' '; }
S='__Host-isvg-publisher'
check 'signed out' '"configured":true,"user":null,"csrf":null' "$(curl -s $B/session.php)"
check 'an unknown session id is not adopted' '"user":null' "$(curl -s -H "Cookie: $S=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" $B/session.php)"
check 'a session id with a path is refused' '"user":null' "$(curl -s -H "Cookie: $S=../../../../config.json" $B/session.php)"
LOGIN=$(curl -s -i $B/login.php)
check 'login goes to Meta-Wiki with PKCE' 'Location: https://meta.wikimedia.org/w/rest.php/oauth2/authorize\?.*code_challenge_method=S256' "$LOGIN"
check 'login cookie is locked down' 'Set-Cookie: __Host-isvg-login=.*path=/; secure; HttpOnly; SameSite=Lax' "$LOGIN"
check 'no session file before a completed sign-in' '^0$' "$(files)"
COOKIE=$(sed -nE 's/^Set-Cookie: (__Host-isvg-login=[^;]+).*/\1/p' <<<"$LOGIN" | tr -d '\r')
BACK=$(curl -s -i -H "Cookie: $COOKIE" "$B/callback.php?state=wrong&code=x")
check 'a wrong state fails' 'Location: .*publish.html\?signin=failed' "$BACK"
check 'the login cookie is used once' 'Set-Cookie: __Host-isvg-login=deleted|Set-Cookie: __Host-isvg-login=;' "$BACK"
STATE=$(sed -nE 's/.*[?&]state=([^&]+).*/\1/p' <<<"$LOGIN")
check 'the right state is recognised' 'signin=cancelled' "$(curl -s -i -H "Cookie: $COOKIE" "$B/callback.php?state=$STATE&error=access_denied")"
check 'a callback without the cookie fails' 'signin=failed' "$(curl -s -i "$B/callback.php?state=$STATE&code=x")"
check 'a malformed login cookie fails' 'signin=failed' "$(curl -s -i -H 'Cookie: __Host-isvg-login=%7B%22state%22%3A%5B1%5D%7D' "$B/callback.php?state=x&code=x")"

# A signed-in session, written as PHP itself would.
mkdir -m 700 -p "$T/publisher-sessions"
ID=abcdefghijklmnopqrstuvwxyz012345
session() { php -r '$s = ["user" => "Ada", "csrf" => "C1", "tokens" => ["access" => "TOKEN-A", "refresh" => null, "expires" => time() + 9999], "stash" => [], "seen" => time() - (int) $argv[1]];
  foreach ($s as $k => $v) echo $k, "|", serialize($v);' "$1" > "$T/publisher-sessions/sess_$ID"; }
session 0; C="Cookie: $S=$ID"
IS=$(curl -s -i -H "$C" $B/session.php)
check 'the author is recognised' '"user":"Ada","csrf":"C1"' "$IS"
check 'answers are never cached' 'Cache-Control: no-store' "$IS"
check 'tokens never leave the server' '^0$' "$(grep -c 'TOKEN-A' <<<"$IS")"
check 'POST without the CSRF header' '403' "$(curl -s -i -X POST -H "$C" $B/stash.php)"
check 'POST with a wrong CSRF header' '403' "$(curl -s -i -X POST -H "$C" -H 'X-CSRF: no' $B/stash.php)"
check 'POST from another site' '403' "$(curl -s -i -X POST -H "$C" -H 'X-CSRF: C1' -H 'Origin: https://evil.example' $B/stash.php)"
check 'POST without a session' '401' "$(curl -s -i -X POST -H 'X-CSRF: C1' $B/stash.php)"
check 'GET is refused' '405' "$(curl -s -i -H "$C" $B/stash.php)"
echo '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>' > "$T/bad.svg"
up() { curl -s -i -H "$C" -H 'X-CSRF: C1' -F "file=@$1" -F filename=a.svg $B/stash.php; }
check 'an upload arrives and a script is refused' '422|still contains a <script>' "$(up "$T/bad.svg")"
cp "$T/bad.svg" "$T/bad.html"; check 'only .svg' '415' "$(up "$T/bad.html")"
php -r 'echo "<svg xmlns=\"http://www.w3.org/2000/svg\">", str_repeat("<g/>", 199000), "<script/></svg>";' > "$T/many.svg"
START=$(date +%s); MANY=$(up "$T/many.svg"); TOOK=$(($(date +%s) - START))
check 'a drawing at the element limit is read to its end' 'still contains a <script>' "$MANY"
check "and quickly (${TOOK} s)" '^[0-5]$' "$TOOK"
php -r 'echo "<svg xmlns=\"http://www.w3.org/2000/svg\">", str_repeat("<g/>", 200001), "</svg>";' > "$T/more.svg"
check 'over the element limit' 'too many elements' "$(up "$T/more.svg")"
check 'over 10 MB' '413' "$(head -c 10600000 /dev/zero > "$T/big.svg"; up "$T/big.svg")"
check 'publishing needs a check first' '409' "$(curl -s -i -H "$C" -H 'X-CSRF: C1' -H 'Content-Type: application/json' -d '{"stash":"x"}' $B/publish.php)"
check 'signing out' '"ok":true' "$(curl -s -X POST -H "$C" -H 'X-CSRF: C1' $B/logout.php)"
check 'the session is gone' '^0 .*"user":null' "$(files) $(curl -s -H "$C" $B/session.php)"
session 20000
check 'an idle session expires' '"user":null' "$(curl -s -H "$C" $B/session.php)"
chmod 644 "$T/config.json"
check 'a readable config file is refused' '"configured":false' "$(curl -s $B/session.php)"
check 'nothing secret in the log' '^0$' "$(grep -cE 'TOKEN-A|test-secret|C1' "$T/server.log")"
[ $FAILED = 0 ] && echo 'all passed'
exit $FAILED
