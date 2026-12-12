// Abaixo-assinado "Queremos O Deus Cobra nas telas do cinema!"
// Guarda as assinaturas num banco Redis (Upstash) ligado pela Vercel.
// Variáveis de ambiente (a Vercel cria sozinha ao ligar o banco):
//   KV_REST_API_URL + KV_REST_API_TOKEN   (ou UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN)
// Opcional: ADMIN_TOKEN -> baixar a lista completa em /api/assinar?exportar=SEU_TOKEN

const crypto = require("crypto");

const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const P = "deuscobra:";

const UFS = ["AC","AL","AP","AM","BA","CE","DF","ES","GO","MA","MT","MS","MG","PA","PB","PR","PE","PI","RJ","RN","RS","RO","RR","SC","SP","SE","TO","EX"];

async function redis(cmds) {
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
}

const clean = (s, n) => String(s || "").replace(/[<>\u0000-\u001f]/g, "").replace(/\s+/g, " ").trim().slice(0, n);

function primeiroNome(nome) {
  const partes = nome.split(" ");
  return partes[0] + (partes.length > 1 ? " " + partes[partes.length - 1][0] + "." : "");
}

async function resumo() {
  const [total, recentes] = await redis([["SCARD", P + "emails"], ["LRANGE", P + "recentes", 0, 11]]);
  return { total: Number(total) || 0, recentes: (recentes || []).map((s) => JSON.parse(s)) };
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!URL_ || !TOKEN) {
    return res.status(503).json({ erro: "O abaixo-assinado ainda está sendo configurado. Volte em instantes." });
  }

  try {
    if (req.method === "GET") {
      const q = req.query || {};
      if (q.exportar && process.env.ADMIN_TOKEN && q.exportar === process.env.ADMIN_TOKEN) {
        const [todas] = await redis([["LRANGE", P + "todas", 0, -1]]);
        const linhas = ["data;nome;email;cidade;uf"].concat(
          (todas || []).map((s) => {
            const a = JSON.parse(s);
            return [a.data, a.nome, a.email, a.cidade, a.uf].map((v) => '"' + String(v).replace(/"/g, '""') + '"').join(";");
          })
        );
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", 'attachment; filename="assinaturas-deus-cobra.csv"');
        return res.status(200).send("﻿" + linhas.join("\n"));
      }
      return res.status(200).json(await resumo());
    }

    if (req.method !== "POST") return res.status(405).json({ erro: "Método não permitido." });

    let b = req.body || {};
    if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = {}; } }

    if (b.site) return res.status(200).json(await resumo()); // campo-isca contra robôs

    const nome = clean(b.nome, 80);
    const email = clean(b.email, 120).toLowerCase();
    const cidade = clean(b.cidade, 60);
    const uf = clean(b.uf, 2).toUpperCase();

    if (nome.length < 3 || !nome.includes(" ")) return res.status(400).json({ erro: "Escreva seu nome e sobrenome." });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return res.status(400).json({ erro: "Confira o seu e-mail." });
    if (cidade.length < 2) return res.status(400).json({ erro: "Escreva a sua cidade." });
    if (!UFS.includes(uf)) return res.status(400).json({ erro: "Escolha o seu estado." });
    if (!b.concordo) return res.status(400).json({ erro: "Marque a caixa de apoio para assinar." });

    // limite simples: 20 assinaturas por hora por conexão
    const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "x";
    const ipKey = P + "ip:" + crypto.createHash("sha256").update(ip).digest("hex").slice(0, 24);
    const [vezes] = await redis([["INCR", ipKey], ["EXPIRE", ipKey, 3600, "NX"]]);
    if (vezes > 20) return res.status(429).json({ erro: "Muitas assinaturas seguidas desta conexão. Tente mais tarde." });

    const hash = crypto.createHash("sha256").update(email).digest("hex");
    const [novo] = await redis([["SADD", P + "emails", hash]]);
    if (!novo) {
      const r = await resumo();
      return res.status(200).json({ ...r, jaAssinou: true });
    }

    const data = new Date().toISOString();
    const publico = JSON.stringify({ nome: primeiroNome(nome), cidade, uf, data });
    const completo = JSON.stringify({ nome, email, cidade, uf, data });
    await redis([
      ["LPUSH", P + "recentes", publico],
      ["LTRIM", P + "recentes", 0, 49],
      ["RPUSH", P + "todas", completo],
    ]);

    return res.status(200).json({ ...(await resumo()), ok: true });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ erro: "Não foi possível registrar agora. Tente de novo em instantes." });
  }
};
