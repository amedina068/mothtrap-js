// Fake secrets in many forms, and the places of an event that can have them. The code builds the
// tokens, because a real form in this file looks like a leak.
import type { NodeClient } from "../src/client";

const a = (length: number, from = "Zq7Rk2Lm9Xp4Vt8Bn3Hs6Wd1Fg5Jc0Yu") =>
  from.repeat(5).slice(0, length);
const r = a(40, "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T0");
const pem = `-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA0PRIVKEYBODYLINE1abcdefgh\nPRIVKEYBODYLINE2ijklmnop==\n-----END RSA PRIVATE KEY-----`;
const card = "4111111111111111";
export const SECRETS: [name: string, text: string, secret: string][] = [
  ["ghp", `token is ghp_${a(36)}`, a(36)],
  ["ghp-bare", `ghp_${a(36)}`, a(36)],
  ["gho", `use gho_${a(36)} now`, a(36)],
  ["ghs", `ghs_${a(36)}`, a(36)],
  ["github_pat", `pat github_pat_${a(40)}`, a(40)],
  ["gitlab", `glpat-${a(20)}`, a(20)],
  ["aws-akia", `key AKIAIOSFODNN7EXAMPLE used`, "IOSFODNN7EXAMPLE"],
  ["aws-asia", `ASIAIOSFODNN7EXAMPLE`, "IOSFODNN7EXAMPLE"],
  [
    "aws-secret-kv",
    `aws_secret_access_key=wJalrXUtnFEMI/K7MDENG/bPxRfiCYzEXAMPLEKEY`,
    "bPxRfiCYzEXAMPLEKEY",
  ],
  [
    "aws-presigned",
    `GET https://b.s3.amazonaws.com/k?X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F2026&X-Amz-Signature=${a(32, "0123456789abcdef")}&X-Amz-Security-Token=FwoGZXIvYXdz${a(20)}`,
    a(32, "0123456789abcdef"),
  ],
  ["stripe-live", `sk_live_${a(24)}`, a(24)],
  ["stripe-test", `bad key sk_test_${a(24)}.`, a(24)],
  ["stripe-rk", `rk_live_${a(24)}`, a(24)],
  ["whsec", `whsec_${a(32)}`, a(32)],
  ["openai", `sk-proj-${a(40)}`, a(40)],
  ["anthropic", `sk-ant-api03-${a(40)}`, a(40)],
  ["google", `AIza${a(35)}`, a(35)],
  ["xoxb", `xoxb-1234567890-${a(24)}`, a(24)],
  ["mts", `mts_${a(32)}`, a(32)],
  ["rbp", `rbp_${a(32)}`, a(32)],
  ["jwt", `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.${a(30)}`, a(30)],
  ["bearer", `Authorization: Bearer ${a(30)}`, a(30)],
  ["bearer-lc", `sent bearer ${a(30)}`, a(30)],
  ["bearer-only-letters-dash", `Bearer abcde-fghij-klmno`, "fghij-klmno"],
  ["basic", `Basic dXNlcjpwYXNzd29yZDEyMzQ1`, "dXNlcjpwYXNzd29yZDEyMzQ1"],
  ["auth-token", `Authorization: Token ${a(30)}`, a(30)],
  ["auth-apikey", `authorization: ApiKey ${a(30)}`, a(30)],
  ["auth-raw", `Authorization: ${a(30)}`, a(30)],
  [
    "auth-digest",
    `Authorization: Digest username="bob", nonce="n1", response="${a(32, "0123456789abcdef")}"`,
    a(32, "0123456789abcdef"),
  ],
  ["pg", `connect postgres://admin:S3cretPassw0rd@db.internal:5432/app failed`, "S3cretPassw0rd"],
  ["mongo", `mongodb+srv://u:S3cretPassw0rd@cluster0.mongodb.net/x`, "S3cretPassw0rd"],
  ["redis", `redis://:S3cretPassw0rd@127.0.0.1:6379`, "S3cretPassw0rd"],
  ["userinfo-token", `git clone https://${a(30)}@github.com/o/r.git`, a(30)],
  ["userinfo-at", `smtp://user@x.com:pa@ssW0rdXY@smtp.host.com:587`, "ssW0rdXY"],
  ["userinfo-noscheme", `failed for admin:S3cretPassw0rd@db.internal.com`, "S3cretPassw0rd"],
  ["userinfo-slash", `mysql://root:pa/ss9W0rdXY@localhost/db`, "ss9W0rdXY"],
  ["userinfo-hash", `mysql://root:pa#ss9W0rdXY@localhost/db`, "ss9W0rdXY"],
  ["userinfo-q", `mysql://root:pa?ss9W0rdXY@localhost/db`, "ss9W0rdXY"],
  ["userinfo-space", `redis://:S3cret Passw0rd@host`, "Passw0rd"],
  ["ado", `Server=db;Database=x;User Id=sa;Password=S3cretPassw0rd;`, "S3cretPassw0rd"],
  ["ado-pwd", `Server=db;Uid=sa;Pwd=S3cretPassw0rd`, "S3cretPassw0rd"],
  ["jdbc", `jdbc:mysql://h/db?user=a&password=S3cretPassw0rd&ssl=true`, "S3cretPassw0rd"],
  ["dsn-kv", `host=db user=x password=S3cretPassw0rd dbname=y`, "S3cretPassw0rd"],
  [
    "azure",
    `DefaultEndpointsProtocol=https;AccountName=a;AccountKey=${a(40)}==;EndpointSuffix=core.windows.net`,
    a(40),
  ],
  ["azure-sas", `https://a.blob.core.windows.net/c/b?sv=2022&sig=${a(40)}%3D&se=2027`, a(40)],
  ["slack-hook", `POST https://hooks.slack.com/services/T0AAAAAAA/B0BBBBBBB/${a(24)} 404`, a(24)],
  ["slack-workflow", `https://hooks.slack.com/triggers/T0AAAAAAA/1234567890/${a(32)}`, a(32)],
  ["discord", `https://discord.com/api/webhooks/123456789012345678/${a(60)}`, a(60)],
  ["telegram", `https://api.telegram.org/bot123456789:AAH${a(32)}/sendMessage`, a(32)],
  ["telegram-bare", `bot token 123456789:AAH${a(32)}`, a(32)],
  [
    "teams-logic",
    `https://prod-1.westus.logic.azure.com/workflows/abc/triggers/manual/paths/invoke?api-version=1&sp=%2Ftriggers&sig=${a(43)}`,
    a(43),
  ],
  [
    "teams-office",
    `https://acme.webhook.office.com/webhookb2/11111111-2222-3333-4444-555555555555@66666666-2222-3333-4444-555555555555/IncomingWebhook/${a(32, "0123456789abcdef")}/77777777-2222-3333-4444-555555555555`,
    a(32, "0123456789abcdef"),
  ],
  [
    "gchat",
    `https://chat.googleapis.com/v1/spaces/AAAA/messages?key=AIzaSy${a(30)}&token=${a(43)}`,
    a(43),
  ],
  [
    "gchat-json",
    `{"url":"https://chat.googleapis.com/v1/spaces/AAAA/messages?key=k1\\u0026token=${a(43)}"}`,
    a(43),
  ],
  ["zapier", `https://hooks.zapier.com/hooks/catch/1234567/${a(8)}/`, a(8)],
  ["make", `https://hook.eu1.make.com/${a(32)}`, a(32)],
  ["pem", pem, "PRIVKEYBODYLINE2"],
  ["pem-esc", JSON.stringify({ k: pem }), "PRIVKEYBODYLINE2"],
  ["pem-trunc", pem.slice(0, 100), "PRIVKEYBODY"],
  [
    "pem-openssh",
    `-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEPRIVKEYBODYLINE2\n-----END OPENSSH PRIVATE KEY-----`,
    "PRIVKEYBODYLINE2",
  ],
  [
    "pem-pgp",
    `-----BEGIN PGP PRIVATE KEY BLOCK-----\n\nlQOYBFPRIVKEYBODYLINE2\n-----END PGP PRIVATE KEY BLOCK-----`,
    "PRIVKEYBODYLINE2",
  ],
  ["card", `card ${card} declined`, card],
  ["card-sp", `card 4111 1111 1111 1111 declined`, "4111 1111 1111"],
  ["card-dash", `4111-1111-1111-1111`, "4111-1111-1111"],
  ["card-amex", `amex 378282246310005.`, "378282246310005"],
  ["card-adj", `order_4111111111111111_x`, card],
  ["kv-pass", `password=S3cretPassw0rd`, "S3cretPassw0rd"],
  ["kv-pass-space", `password = S3cretPassw0rd`, "S3cretPassw0rd"],
  ["kv-pass-colon", `password: S3cretPassw0rd`, "S3cretPassw0rd"],
  ["kv-pass-colon-alpha", `password: hunterhunter`, "hunterhunter"],
  ["kv-pass-arrow", `'password' => 'S3cretPassw0rd'`, "S3cretPassw0rd"],
  ["kv-pass-json", `{"password":"S3cretPassw0rd"}`, "S3cretPassw0rd"],
  [
    "kv-pass-json2",
    JSON.stringify(JSON.stringify({ user: { password: "S3cretPassw0rd" } })),
    "S3cretPassw0rd",
  ],
  [
    "kv-pass-json3",
    JSON.stringify(JSON.stringify(JSON.stringify({ password: "S3cretPassw0rd" }))),
    "S3cretPassw0rd",
  ],
  ["kv-pass-nested-obj", `{"password":{"value":"S3cretPassw0rd"}}`, "S3cretPassw0rd"],
  ["kv-pass-list", `{"tokens":["S3cretPassw0rd","other"]}`, "S3cretPassw0rd"],
  ["kv-pass-num", `{"password":123456789012}`, "123456789012"],
  ["kv-pin", `pin=918273`, "918273"],
  ["kv-apikey", `apiKey: 'S3cretPassw0rd99'`, "S3cretPassw0rd99"],
  ["kv-client-secret", `client_secret=S3cretPassw0rd`, "S3cretPassw0rd"],
  ["kv-my-token", `MY_SERVICE_TOKEN=S3cretPassw0rd99`, "S3cretPassw0rd99"],
  ["kv-cookie-line", `Cookie: a=1; session=S3cretPassw0rd99; b=2`, "S3cretPassw0rd99"],
  ["kv-setcookie", `Set-Cookie: sid=S3cretPassw0rd99; HttpOnly`, "S3cretPassw0rd99"],
  ["kv-xapikey", `X-Api-Key: S3cretPassw0rd99`, "S3cretPassw0rd99"],
  ["kv-cli", `mysqldump --password S3cretPassw0rd99 db`, "S3cretPassw0rd99"],
  ["kv-cli-eq", `run --password=S3cretPassw0rd99 db`, "S3cretPassw0rd99"],
  ["kv-curl-u", `curl -u admin:S3cretPassw0rd99 https://x`, "S3cretPassw0rd99"],
  ["kv-xml", `<password>S3cretPassw0rd99</password>`, "S3cretPassw0rd99"],
  ["kv-yaml", `db:\n  password: S3cretPassw0rd99\n`, "S3cretPassw0rd99"],
  ["kv-env-quoted", `DB_PASSWORD="S3cret Passw0rd99"`, "Passw0rd99"],
  ["kv-query", `/cb?code=S3cretPassw0rd99&state=1`, "S3cretPassw0rd99"],
  ["kv-url-token", `https://x.com/reset?token=S3cretPassw0rd99`, "S3cretPassw0rd99"],
  ["kv-url-sig", `https://x.com/f?signature=S3cretPassw0rd99`, "S3cretPassw0rd99"],
  ["path-reset", `https://x.com/reset-password/${a(40)}`, a(40)],
  [
    "sql",
    `INSERT INTO u (email,password) VALUES ('a@b.com','S3cretPassw0rd99')`,
    "S3cretPassw0rd99",
  ],
  ["sql-set", `UPDATE u SET password='S3cretPassw0rd99' WHERE id=1`, "S3cretPassw0rd99"],
  ["pct-pass", encodeURIComponent('{"password":"S3cretPassw0rd99"}'), "S3cretPassw0rd99"],
  ["pct-kv", `next=%2Fcb%3Fpassword%3DS3cretPassw0rd99`, "S3cretPassw0rd99"],
  ["pct2-kv", `next=%252Fcb%253Fpassword%253DS3cretPassw0rd99`, "S3cretPassw0rd99"],
  ["pct3-kv", `next=%25252Fcb%25253Fpassword%25253DS3cretPassw0rd99`, "S3cretPassw0rd99"],
  ["pct-ghp", `x=ghp%5F${a(36)}`, a(36)],
  ["pct-pg", encodeURIComponent("postgres://admin:S3cretPassw0rd@db:5432/app"), "S3cretPassw0rd"],
  ["pct-bearer", `h=Bearer%20${a(30)}`, a(30)],
  ["uni-esc", `{"pass\\u0077ord":"S3cretPassw0rd99"}`, "S3cretPassw0rd99"],
  ["form", `user=a&password=S3cretPassw0rd99&x=1`, "S3cretPassw0rd99"],
  ["form-amp", `password=S3cret&Passw0rd99=&x=1`, "Passw0rd99"],
  ["form-semi", `a=1; password=S3cretPassw0rd99`, "S3cretPassw0rd99"],
  ["xml", `<login><user>bob</user><password>Zq7Rk2Lm9Xp4</password></login>`, "Zq7Rk2Lm9Xp4"],
  [
    "soap",
    `<wsse:UsernameToken><wsse:Username>bob</wsse:Username><wsse:Password Type="PasswordText">Zq7Rk2Lm9Xp4</wsse:Password></wsse:UsernameToken>`,
    "Zq7Rk2Lm9Xp4",
  ],
  ["xml-apikey", `<ApiKey>Zq7Rk2Lm9Xp4</ApiKey>`, "Zq7Rk2Lm9Xp4"],
  ["html-input", `<input name="password" value="Zq7Rk2Lm9Xp4">`, "Zq7Rk2Lm9Xp4"],
  ["dotnet-config", `<add key="ClientSecret" value="Zq7Rk2Lm9Xp4" />`, "Zq7Rk2Lm9Xp4"],
  ["prose", `my password is Zq7Rk2Lm9Xp4`, "Zq7Rk2Lm9Xp4"],
  ["prose2", `Password reset. Temporary password Zq7Rk2Lm9Xp4 expires soon`, "Zq7Rk2Lm9Xp4"],
  ["netrc", `machine api.example.com login bob password Zq7Rk2Lm9Xp4`, "Zq7Rk2Lm9Xp4"],
  ["csv", `user,password\nbob,Zq7Rk2Lm9Xp4`, "Zq7Rk2Lm9Xp4"],
  ["tsv", `password\tZq7Rk2Lm9Xp4`, "Zq7Rk2Lm9Xp4"],
  ["pipe", `password|Zq7Rk2Lm9Xp4`, "Zq7Rk2Lm9Xp4"],
  ["semi", `password;Zq7Rk2Lm9Xp4`, "Zq7Rk2Lm9Xp4"],
  ["php-dump", `["password"]=>\n  string(12) "Zq7Rk2Lm9Xp4"`, "Zq7Rk2Lm9Xp4"],
  ["ndjson", `{"a":1}\n{"password":"Zq7Rk2Lm9Xp4"}`, "Zq7Rk2Lm9Xp4"],
  ["bom-json", `\uFEFF{"password":"Zq7Rk2Lm9Xp4"}`, "Zq7Rk2Lm9Xp4"],
  ["xssi", `)]}'\n{"password":"Zq7Rk2Lm9Xp4"}`, "Zq7Rk2Lm9Xp4"],
  ["json-comment", `// c\n{"password":"Zq7Rk2Lm9Xp4"}`, "Zq7Rk2Lm9Xp4"],
  ["json-trailing", `{"password":"Zq7Rk2Lm9Xp4",}`, "Zq7Rk2Lm9Xp4"],
  [
    "multipart-as-text",
    `--b\r\nContent-Disposition: form-data; name="password"\r\n\r\nZq7Rk2Lm9Xp4\r\n--b--`,
    "Zq7Rk2Lm9Xp4",
  ],
  ["graphql", `mutation { login(email: "a", password: "Zq7Rk2Lm9Xp4") { id } }`, "Zq7Rk2Lm9Xp4"],
  ["graphql-vars", `mutation Login { login(input: {password: "Zq7Rk2Lm9Xp4"}) }`, "Zq7Rk2Lm9Xp4"],
  ["otp-sms", `Your verification code is 918273645`, "918273645"],
  ["cli", `set-password bob Zq7Rk2Lm9Xp4`, "Zq7Rk2Lm9Xp4"],
  ["yaml-block", `password: |\n  Zq7Rk2Lm9Xp4`, "Zq7Rk2Lm9Xp4"],
  ["ini", `[auth]\npassword Zq7Rk2Lm9Xp4`, "Zq7Rk2Lm9Xp4"],
  ["alpha-colon", `password: hunterhunter`, "hunterhunter"],
  ["alpha-token", `token: hunterhunter`, "hunterhunter"],
  ["upper-colon", `Token: abcdEFGHijkl`, "abcdEFGHijkl"],
  ["url-code", `/cb?code=Zq7Rk2Lm9Xp4&state=1`, "Zq7Rk2Lm9Xp4"],
  [
    "reset-url",
    `Open https://app.test/password/reset/Zq7Rk2Lm9Xp4Zq7Rk2Lm9Xp4Zq7Rk2Lm9Xp4 to reset your password`,
    "Zq7Rk2Lm9Xp4".repeat(3),
  ],
  ["magic-link", `https://app.test/auth/magic/Zq7Rk2Lm9Xp4Zq7Rk2Lm9Xp4`, "Zq7Rk2Lm9Xp4".repeat(2)],
  ["invite", `invite token Zq7Rk2Lm9Xp4Zq7Rk2Lm9Xp4`, "Zq7Rk2Lm9Xp4"],
  ["session-line", `session Zq7Rk2Lm9Xp4Zq7Rk2Lm9Xp4`, "Zq7Rk2Lm9Xp4"],
  ["secret-eq-space", `secret= Zq7Rk2Lm9Xp4`, "Zq7Rk2Lm9Xp4"],
  ["two-pass", `old=Zq7Rk2Lm9Xp4 new=x password change`, "Zq7Rk2Lm9Xp4"],
  ["recovery", `recovery codes:\n abcd1-efgh2\n ijkl3-mnop4`, "abcd1-efgh2"],
  [
    "mnemonic",
    `secret phrase: abandon ability able about above absent absorb abstract`,
    "ability able about",
  ],

  ["ghp 30 chars (cut token)", `bad ghp_${r.slice(0, 30)}`, r.slice(0, 30)],
  ["ghp after _", `KEY_ghp_${r.slice(0, 36)}`, r.slice(0, 36)],
  ["ghp after letter", `tokenghp_${r.slice(0, 36)}`, r.slice(0, 36)],
  ["ghp after \\n in JSON text", `{\\"log\\":\\"retry\\nghp_${r.slice(0, 36)}\\"}`, r.slice(0, 36)],
  ["openrouter sk-or-v1", `401 for sk-or-v1-${r}`, r],
  ["sk- other prefix", `401 for sk-lf-${r.slice(0, 24)}`, r.slice(0, 24)],
  ["sk- short", `401 sk-${r.slice(0, 24)}`, r.slice(0, 24)],
  ["stripe short", `sk_live_${r.slice(0, 9)}`, r.slice(0, 9)],
  [
    "JWT 2 parts (cut)",
    `token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIiwibmFtZSI6ImJvYiJ9`,
    "eyJzdWIiOiIxIiwibmFtZSI6ImJvYiJ9",
  ],
  ["JWE", `eyJhbGciOiJSU0EtT0FFUCJ9.${r}.${r}.${r}.${r}`, r],
  ["JWT payload not eyJ", `eyJhbGciOiJIUzI1NiJ9.IHsic3ViIjoiMSJ9.${r}`, r],
  ["slack xoxc", `xoxc-1234567890-${r}`, r],
  ["slack xoxd cookie", `xoxd-${r}`, r],
  ["aws AKIA glued", `AKIAIOSFODNN7EXAMPLE_backup`, "IOSFODNN7EXAMPLE"],
  ["bearer in JSON \\n", `x\\nBearer ${r}`, r],

  [
    "URL with login and query",
    `postgres://admin:S3cretPassw0rd@db.internal/app?sslmode=require`,
    "S3cretPassw0rd",
  ],
  ["redis URL with query", `redis://:S3cretPassw0rd@cache:6379/0?timeout=5`, "S3cretPassw0rd"],
  ["token and pair", `ghp_${"a1B2".repeat(9)}&x=1`, "a1B2".repeat(9)],
  ["token as key", `ghp_${"a1B2".repeat(9)}=1`, "a1B2".repeat(9)],
  [
    "slack hook with query",
    `https://hooks.slack.com/services/T0AAAAAAA/B0BBBBBBB/${"a1B2".repeat(6)}?x=1`,
    "a1B2".repeat(6),
  ],
  ["callback url code", `https://app.test/cb?code=Zq7Rk2Lm9Xp4&state=1`, "Zq7Rk2Lm9Xp4"],
  ["reset url token", `https://app.test/reset?token=Zq7Rk2Lm9Xp4`, "Zq7Rk2Lm9Xp4"],
  ["amqp url pwd with &", `amqp://u:S3cretPassw0rd&x=y@h`, "S3cretPassw0rd"],
];

/** The names of a value that never goes out. */
export const KEYS: string[] = `
password passwd pass_word passphrase passcode pwd secret token api_key access_key private_key
encryption_key license_key auth authorization authentication authCode oauth oauth_code bearer
jwt contraseña contrasena credential credentials cookie cookies session_id sessid session csrf
xsrf _csrf credit_card card_number cc_number cvv cvc ssn userSsn SSNs dsn db_dsn dsnUrl
signature access_code otp_code security_code verification_code recovery_code otp pin sid sig
db_pass dbpass pass user_pass clave userPin DBPass apikey apiKey x-api-key client_secret
refreshToken id_token access_token stripeSignature password_confirmation currentPassword
newPassword secret_answer sessionKey sessionToken authToken AUTH_KEY SECRET_KEY_BASE tokens
secrets auth_header proxy-authorization set-cookie x-auth-token remember_token
two_factor_secret recovery_codes mfa_code totp password1 passwordHash hashed_password
private_token personal_access_token sas_token user_password smtp_password MYSQL_PWD PGPASSWORD
AWS_SECRET_ACCESS_KEY GITHUB_TOKEN NPM_TOKEN apiSecret secretAccessKey clientSecret
authorization_code connect.sid laravel_session XSRF-TOKEN JSESSIONID PHPSESSID __session
auth_tkt x-goog-api-key x-amz-security-token x-csrf-token x-xsrf-token x-hub-signature-256
x-shopify-access-token privateKeyPem passphrase_hint appsecret app_secret consumerSecret
otpauth_url sasl_password sessionid user_session loginToken bearerToken jwtSecret cardCvc
card_cvc pinCode pin_code
`
  .trim()
  .split(/\s+/);

/** The names of an object that never goes out. */
export const PARENTS: string[] = `
authorization authentication oauth credentials credential cookie cookies sessions secret
secrets token tokens jwt passwords password pwd api_key apiKey signature bearer otp pin csrf
credit_card dsn private_key access_key auth_config authConfig sessionData tokenData
userCredentials secretsManager
`
  .trim()
  .split(/\s+/);

/** The names of the fields in these objects. */
export const CHILDREN: string[] = `
value v data id name user username p k u raw hash header headers body content str text secret
key code pass login email sid jti sub val list items config current refresh access client
bearer basic sessionId
`
  .trim()
  .split(/\s+/);

type Run = (client: NodeClient, text: string) => unknown;

const request = (client: NodeClient, url: string, headers = {}, body?: unknown) =>
  client.withRequest({ method: "POST", url, headers: { host: "h", ...headers }, body }, () =>
    client.captureException(new Error("x")),
  );
const post = (client: NodeClient, type: string, body: unknown) =>
  request(client, "/p", { "content-type": type }, body);
const capture = (client: NodeClient, context: object) =>
  client.captureException(new Error("x"), context);
const crumb = (client: NodeClient, breadcrumb: object) =>
  client.withScope(() => {
    client.addBreadcrumb(breadcrumb);
    client.captureException(new Error("x"));
  });
const FORM = "application/x-www-form-urlencoded";
const line = (text: string) => text.replace(/[\r\n]+/g, " ");

export const PLACES: Record<string, Run> = {
  message: (client, v) => client.captureMessage(`failed: ${v}`),
  params: (client, v) => client.captureMessage("failed: {v}", "info", { params: { v } }),
  error: (client, v) => client.captureException(new Error(v)),
  cause: (client, v) => client.captureException(new Error("outer", { cause: new Error(v) })),
  property: (client, v) =>
    client.captureException(Object.assign(new Error("x"), { detail: v, response: { data: v } })),
  extra: (client, v) => capture(client, { extra: { note: v, deep: { list: [v] } } }),
  context: (client, v) => capture(client, { contexts: { job: { note: v } } }),
  tag: (client, v) => capture(client, { tags: { note: v } }),
  crumb: (client, v) => crumb(client, { message: v }),
  "crumb data": (client, v) => crumb(client, { data: { note: v, url: v } }),
  header: (client, v) => request(client, "/p", { "x-custom": line(v) }),
  referer: (client, v) =>
    request(client, "/p", { referer: `https://r.example/x?q=${encodeURIComponent(v)}` }),
  query: (client, v) => request(client, `/p?q=${encodeURIComponent(v)}`),
  "raw query": (client, v) => request(client, `/p?${line(v)}`),
  path: (client, v) => request(client, `/p/${encodeURI(line(v))}`),
  "raw path": (client, v) => request(client, `/p/${line(v)}`),
  json: (client, v) => post(client, "application/json", { note: v, arr: [v] }),
  "bad json": (client, v) => post(client, "application/json", `oops ${v}`),
  "json text": (client, v) => post(client, "application/json", v),
  text: (client, v) => post(client, "text/plain", v),
  xml: (client, v) => post(client, "text/xml", v),
  form: (client, v) => post(client, FORM, `q=${encodeURIComponent(v)}`),
  "raw form": (client, v) => post(client, FORM, v),
};

/** True when the JSON of an event has the text. */
export const hasText = (json: string, text: string): boolean =>
  json.includes(text) || json.includes(JSON.stringify(text).slice(1, -1));

/**
 * The places with a leak of each secret. `send` runs the calls on one client, and gives the JSON of
 * each event.
 */
export async function leaks(
  send: (run: (client: NodeClient) => void) => Promise<string[]>,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const places = Object.entries(PLACES);
  for (const [name, text, secret] of SECRETS) {
    const events = await send((client) => {
      for (const [, run] of places) run(client, text);
    });
    if (events.length !== places.length) throw new Error(`${name}: ${events.length} events`);
    const found = places.filter((_, index) => hasText(events[index] ?? "", secret));
    if (found.length) out[name] = found.map(([place]) => place).join(", ");
  }
  return out;
}
