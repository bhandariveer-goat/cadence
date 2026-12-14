# Turning on guests, email codes for guests, and Google sign-in

What only the owner can do, in the Supabase and Google Cloud dashboards. The code is
finished and tested against a stand-in; nothing here has been switched on by it.

| Step | Needed for | If it is skipped |
| --- | --- | --- |
| 1. Change Email template | A guest making an account with an email | Their email has a link and no code. The link works in the same browser; typing a code does not |
| 2. Limit on new guests | Many students starting as guests from one school network | After 30 in an hour, new guests still work, but are saved only in their browser until Supabase lets them in |
| 3 to 6 | Continue with Google | The button stays hidden. Everything else works |

## 1. The email a guest gets

A guest who makes an account is sent Supabase's **Change Email Address** email, not the
one new accounts get. By default it has a link and no code.

Supabase > Authentication > Emails > Templates > **Change Email Address**. Make the
subject `Your Cadence code` and the body:

```html
<h2>Your Cadence code</h2>
<p>Type this code to finish making your account:</p>
<p>{{ .Token }}</p>
<p>If you did not ask for this, you can ignore this email.</p>
```

## 2. How many guests one network can start

Supabase lets 30 people an hour start as a guest from one address, and a school is
usually one address.

Supabase > Authentication > Rate Limits > **Anonymous users**: raise it to 300. Cadence
keeps trying for anyone who is turned away, and their week is safe in their browser
meanwhile.

## 3. Google Cloud

Use a **new project**, not the one that reads Gmail and Google Calendar. That one is in
testing and limited to the people on its list; this one only asks for a name and an
email, which Google does not review.

1. [console.cloud.google.com](https://console.cloud.google.com) > New project, named
   `Cadence sign-in`.
2. Google Auth Platform > Branding: app name `Cadence`, your support email, home page
   `https://cadencestudy.com`, privacy policy `https://cadencestudy.com/privacy`, terms
   `https://cadencestudy.com/terms`, and `cadencestudy.com` and `bfflfqtgqdlhtvwspynv.supabase.co` (Google refuses plain `supabase.co`) under
   authorized domains. Audience: **External**.
3. Data access: add only `openid`, `.../auth/userinfo.email` and
   `.../auth/userinfo.profile`.
4. Clients > Create client > **Web application**, named `Supabase`. Under **Authorized
   redirect URIs** add exactly:

   ```
   https://bfflfqtgqdlhtvwspynv.supabase.co/auth/v1/callback
   ```

5. Audience > **Publish app**. Until then only test users can sign in.

**School accounts.** Google blocks students under 18 in a school's Google Workspace from
signing in to apps the school has not approved. Expect "Access blocked" for
`@nuevaschool.org` until the school's IT team allows the client ID from step 4 (Admin
console > Security > API controls > App access control).

## 4. Supabase

Authentication > Sign In / Providers:

1. **Google**: turn it on, and paste the client ID and client secret from step 3. The
   secret goes nowhere else: not in the code, not in a message.
2. **Allow manual linking**: turn it on. Without it a guest cannot make an account with
   Google (they are told to use an email instead).

Authentication > URL Configuration > Redirect URLs, each on its own line:

```
https://cadencestudy.com/**
https://cadenceaiplanning.netlify.app/**
https://jcbnlbkggfcnpmflfpffndbljjcfpldd.chromiumapp.org/**
http://localhost:8123/**
```

The third is the published extension, the last is for trying it on your own computer.

## 5. Cadence

In `src/config.js` set `googleSignIn: true`, run `python3 scripts/stamp_pages.py`, and
deploy. The button then appears on Create Account and Sign In, and the privacy page adds
what Google is sent.

## 6. Try it before telling anyone

| Try | Expect |
| --- | --- |
| Create Account > Continue with Google, with a Google account Cadence has not seen | The box has to be ticked first. Then setup |
| Sign out, Sign In > Continue with Google, same account | Straight to your week, no box |
| Sign In > Continue with Google, with an account Cadence has not seen | "One more step", with the box |
| Make an account with an email, sign out, then use Google with the same address | The same week. Supabase > Authentication > Users shows one user with two providers |
| Continue as Guest, add an assignment, then Create an Account > Continue with Google | The assignment is still there, and the user's ID in Supabase has not changed |
| Press Cancel at Google | Back on the same screen, with a message and nothing changed |
| Account > Manage account > Delete account, with a Google-only account | Google asks again, then you still have to type DELETE and press the last button |
