import { Resend } from "resend";

type Params = { identifier: string; url: string; provider: { from?: string; apiKey?: string } };

export async function sendMagicLink({ identifier: to, url, provider }: Params) {
  const apiKey = process.env.RESEND_API_KEY || undefined;

  if (!apiKey) {
    // Solo en desarrollo local, mientras no haya RESEND_API_KEY.
    if (process.env.NODE_ENV !== "production") {
      console.log(`\n[auth] Link de acceso para ${to}:\n${url}\n`);
      return;
    }
    throw new Error("Falta RESEND_API_KEY: no se puede mandar el link de acceso");
  }

  const resend = new Resend(apiKey);
  const { error } = await resend.emails.send({
    from: provider.from || process.env.EMAIL_FROM || "ManyClaude <onboarding@resend.dev>",
    to,
    subject: "Tu acceso a ManyClaude",
    text: `Entrá a ManyClaude con este link (vence en 15 minutos):\n\n${url}\n\nSi no lo pediste, ignorá este mail.`,
    html: emailHtml(url),
  });
  if (error) throw new Error(`Resend: ${error.message}`);
}

function emailHtml(url: string) {
  const safe = url.replace(/"/g, "&quot;");
  return `<!doctype html><html><body style="margin:0;background:#F4EFE6;font-family:Helvetica,Arial,sans-serif;color:#1F1612">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:48px 16px">
<table width="420" cellpadding="0" cellspacing="0" style="background:#FBF8F2;border:1px solid #E4DACB;border-radius:12px">
<tr><td style="padding:36px 32px">
<div style="font-family:Georgia,serif;font-size:26px;letter-spacing:-0.01em">ManyClaude</div>
<p style="font-size:15px;line-height:1.55;color:#4A3D35;margin:20px 0 28px">Tocá el botón para entrar al panel. El link vence en 15 minutos y sirve una sola vez.</p>
<a href="${safe}" style="display:inline-block;background:#B8593B;color:#FBF8F2;text-decoration:none;padding:12px 22px;border-radius:8px;font-size:15px">Entrar</a>
<p style="font-size:12px;line-height:1.5;color:#8A7B6F;margin:28px 0 0">Si no pediste este acceso, ignorá este mail.</p>
</td></tr></table></td></tr></table></body></html>`;
}
