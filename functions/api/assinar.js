// Abaixo-assinado "Queremos O Deus Cobra nas telas do cinema!" — versão Cloudflare Pages.
// Guarda as assinaturas no mesmo banco Redis (Upstash) de antes.
// Variáveis no painel da Cloudflare (Configurações → Variáveis e segredos):
//   KV_REST_API_URL + KV_REST_API_TOKEN   (ou UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN)
// Opcional: ADMIN_TOKEN -> baixar a lista completa em /api/assinar?exportar=SEU_TOKEN

const P = "deuscobra:";
const UFS = ["AC","AL","AP","AM","BA","CE","DF","ES","GO","MA","MT","MS","MG","PA","PB","PR","PE","PI","RJ","RN","RS","RO","RR","SC","SP","SE","TO","EX"];

const json = (dados, status = 200) =>
  new Response(JSON.stringify(dados), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });

const sha256 = async (t) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)))].map((b) => b.toString(16).padStart(2, "0")).join("");

const clean = (s, n) => String(s || "").replace(/[<>\u0000-\u001f]/g, "").replace(/\s+/g, " ").trim().slice(0, n);

function primeiroNome(nome) {
  const partes = nome.split(" ");
  return partes[0] + (partes.length > 1 ? " " + partes[partes.length - 1][0] + "." : "");
}

export async function onRequest({ request, env }) {
  const URL_ = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
  const TOKEN = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
  if (!URL_ || !TOKEN) return json({ erro: "O abaixo-assinado ainda está sendo configurado. Volte em instantes." }, 503);

  const redis = async (cmds) => {
    const r = await fetch(URL_ + "/pipeline", {
      method: "POST",
      headers: { Authorization: "Bearer " + TOKEN, "Content-Type": "application/json" },
      body: JSON.stringify(cmds),
    });
    if (!r.ok) throw new Error("redis " + r.status);
    const out = await r.json();
    return out.map((x) => {
      if (x.error) throw new Error(x.error);
      return x.result;
    });
  };
  const resumo = async () => {
    const [total, recentes] = await redis([["SCARD", P + "emails"], ["LRANGE", P + "recentes", 0, 11]]);
    return { total: Number(total) || 0, recentes: (recentes || []).map((s) => JSON.parse(s)) };
  };

  try {
    if (request.method === "GET") {
      const q = new URL(request.url).searchParams;
      const exp = q.get("exportar");
      if (exp && env.ADMIN_TOKEN && exp === env.ADMIN_TOKEN) {
        const [todas] = await redis([["LRANGE", P + "todas", 0, -1]]);
        const linhas = ["data;nome;email;cidade;uf"].concat(
          (todas || []).map((s) => {
            const a = JSON.parse(s);
            return [a.data, a.nome, a.email, a.cidade, a.uf].map((v) => '"' + String(v).replace(/"/g, '""') + '"').join(";");
          }),
        );
        return new Response("\ufeff" + linhas.join("\n"), {
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": 'attachment; filename="assinaturas-deus-cobra.csv"',
            "Cache-Control": "no-store",
          },
        });
      }
      return json(await resumo());
    }

    if (request.method !== "POST") return json({ erro: "Método não permitido." }, 405);

    let b = {};
    try {
      b = await request.json();
    } catch {}

    if (b.site) return json(await resumo()); // campo-isca contra robôs

    const nome = clean(b.nome, 80);
    const email = clean(b.email, 120).toLowerCase();
    const cidade = clean(b.cidade, 60);
    const uf = clean(b.uf, 2).toUpperCase();

    if (nome.length < 3 || !nome.includes(" ")) return json({ erro: "Escreva seu nome e sobrenome." }, 400);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json({ erro: "Confira o seu e-mail." }, 400);
    if (cidade.length < 2) return json({ erro: "Escreva a sua cidade." }, 400);
    if (!UFS.includes(uf)) return json({ erro: "Escolha o seu estado." }, 400);
    if (!b.concordo) return json({ erro: "Marque a caixa de apoio para assinar." }, 400);

    // limite simples: 20 assinaturas por hora por conexão
    const ip = request.headers.get("cf-connecting-ip") || String(request.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "x";
    const ipKey = P + "ip:" + (await sha256(ip)).slice(0, 24);
    const [vezes] = await redis([["INCR", ipKey], ["EXPIRE", ipKey, 3600, "NX"]]);
    if (vezes > 20) return json({ erro: "Muitas assinaturas seguidas desta conexão. Tente mais tarde." }, 429);

    const hash = await sha256(email);
    const [novo] = await redis([["SADD", P + "emails", hash]]);
    if (!novo) return json({ ...(await resumo()), jaAssinou: true });

    const data = new Date().toISOString();
    const publico = JSON.stringify({ nome: primeiroNome(nome), cidade, uf, data });
    const completo = JSON.stringify({ nome, email, cidade, uf, data });
    await redis([
      ["LPUSH", P + "recentes", publico],
      ["LTRIM", P + "recentes", 0, 49],
      ["RPUSH", P + "todas", completo],
    ]);

    return json({ ...(await resumo()), ok: true });
  } catch (e) {
    console.error(e);
    return json({ erro: "Não foi possível registrar agora. Tente de novo em instantes." }, 500);
  }
}
