// Cloudflare Email Worker for cadencestudy.com.
//
// Cloudflare Email Routing receives every email sent to an address at
// cadencestudy.com (a catch-all rule sends them all here). This worker passes
// each one, as it arrived, to Cadence's site (netlify/functions/
// inbound-mail.mjs), with the secret that shows it came from here. It keeps
// nothing and logs nothing about the email.
//
//   - An address Cadence does not know (404): the email is refused, so the
//     sender is told it was not delivered.
//   - Too big (over 512 KB) or over a student's 100 emails today: refused.
//   - Anything else that goes wrong: refused with a temporary error, so the
//     sending server tries again later.
//
// Set up (docs/EMAIL_FORWARDING.md): paste this into a new Worker in the
// Cloudflare dashboard, add the secret MAIL_KEY (Settings > Variables and
// Secrets, type Secret), and point Email Routing's catch-all address at it.
// Optional plain variable SITE: where Cadence runs (defaults below).

const MAX_BYTES = 512 * 1024;
const SITE = 'https://cadenceaiplanning.netlify.app';

export default {
  async email(message, env) {
    if (!env.MAIL_KEY) { message.setReject('Cadence email is not set up yet.'); return; }
    if (message.rawSize > MAX_BYTES) { message.setReject('This email is too big for Cadence (512 KB at most).'); return; }
    const raw = await new Response(message.raw).arrayBuffer();
    let res;
    try {
      res = await fetch(`${env.SITE || SITE}/api/inbound-mail`, {
        method: 'POST',
        headers: {
          'content-type': 'message/rfc822',
          'x-cadence-mail-key': env.MAIL_KEY,
          'x-cadence-mail-to': message.to,
          'x-cadence-mail-from': message.from
        },
        body: raw
      });
    } catch {
      throw new Error('Cadence could not be reached. Try again later.');
    }
    if (res.ok) return;
    if (res.status === 404) message.setReject('There is no Cadence address like this one.');
    else if (res.status === 413) message.setReject('This email is too big for Cadence (512 KB at most).');
    else if (res.status === 429) message.setReject('This Cadence address has had too many emails today.');
    else throw new Error(`Cadence answered ${res.status}. Try again later.`);
  }
};
