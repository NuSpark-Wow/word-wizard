// The Word Wizard — Learn...Wow!
// Vercel serverless function: POST /api/word-wizard  { word: "serendipity" }
// Needs ANTHROPIC_API_KEY in Vercel. Optional: KV_REST_API_URL + KV_REST_API_TOKEN (Upstash) for a daily per-visitor limit.

const MODEL = process.env.WW_MODEL || "claude-sonnet-5-5";
const DAILY_LIMIT = parseInt(process.env.WW_DAILY_LIMIT || "40", 10);

const ALLOWED = ["nusparklearnwow.com", "nusparkpublishing.com", "nusparkmarketing.com", "vercel.app", "localhost"];

function originOk(req) {
  const o = req.headers.origin || req.headers.referer || "";
  if (!o) return true;
  try {
    const host = new URL(o).hostname;
    return ALLOWED.some(d => host === d || host.endsWith("." + d));
  } catch (e) { return false; }
}

async function underLimit(req) {
  const url = process.env.KV_REST_API_URL;
  const token = process.env.KV_REST_API_TOKEN;
  if (!url || !token) return true;
  const ip = (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown";
  const day = new Date().toISOString().slice(0, 10);
  const key = `ww:${ip}:${day}`;
  try {
    const r = await fetch(`${url}/pipeline`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify([["INCR", key], ["EXPIRE", key, 86400]])
    });
    const data = await r.json();
    const count = data && data[0] && data[0].result;
    return !count || count <= DAILY_LIMIT;
  } catch (e) { return true; }
}


function parseJSON(text) {
  text = (text || "").replace(/```json|```/gi, "").trim();
  const s = text.indexOf("{"), e = text.lastIndexOf("}");
  if (s < 0 || e < 0) throw new Error("no json");
  let body = text.slice(s, e + 1).replace(/,\s*([}\]])/g, "$1");
  return JSON.parse(body);
}

// Asks Claude, and tries a second time if the first answer can't be read
async function askClaude(system, content, maxTokens, temperature) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const body = {
        model: MODEL,
        max_tokens: maxTokens,
        system: system + (attempt ? "\n\nIMPORTANT: Reply with valid JSON only. No text before or after it." : ""),
        messages: [{ role: "user", content }]
      };
      if (temperature !== undefined) body.temperature = temperature;
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "x-api-key": process.env.ANTHROPIC_API_KEY,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json"
        },
        body: JSON.stringify(body)
      });
      const data = await r.json();
      if (!r.ok) { lastErr = new Error("api " + r.status + " " + JSON.stringify(data).slice(0, 300)); continue; }
      const text = (data.content || []).map(b => b.text || "").join("");
      return parseJSON(text);
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

const SYSTEM = `You are The Word Wizard, a friendly word expert inside Learn...Wow!, an adult learning site that also welcomes families.
The visitor enters a word. Reply with ONLY a JSON object, no other text, using exactly these keys:

{
  "valid": true,
  "message": "",
  "word": "the word, correctly spelled",
  "pronunciation": "simple sound-it-out spelling with the stressed syllable in CAPS, e.g. ser-uhn-DIP-i-tee",
  "part_of_speech": "noun / verb / adjective / adverb / etc. If it has more than one common use, give the main one",
  "definition": "a clear, plain-English definition (1-2 sentences). Wrap 1-3 keywords in **double asterisks**",
  "noun_form_note": "",
  "subject_sentence": "a sentence where the word (or its noun form) is the SUBJECT, and the sentence teaches a surprising, TRUE Learn...Wow! fact",
  "object_sentence": "a sentence where the word (or its noun form) is the OBJECT, also teaching a different surprising, TRUE fact",
  "synonyms": ["up to 3"],
  "prefix_suffix": [{"part": "un-", "type": "prefix or suffix", "meaning": "what it means"}],
  "other_forms": [{"word": "quickly", "part_of_speech": "adverb"}],
  "common_mistakes": [{"mistake": "what people get wrong", "fix": "the right way, with a quick tip to remember it"}]
}

Rules:
- Only a noun can be a subject or object. If the word is not a noun, use its noun form (run -> running, quick -> quickness) and set noun_form_note to a short line like "Since *quick* is an adjective, these sentences use its noun form, *quickness*." If no noun form exists, use the word naturally in each sentence and explain that in noun_form_note.
- In both sentences, wrap the word (or noun form) in **double asterisks**.
- Facts must be real and well established (science, history, nature, the human body, geography, inventions). No made-up facts, no local-only trivia — keep facts national or worldwide.
- prefix_suffix: only real, meaningful prefixes/suffixes in this word. Empty list if none.
- other_forms: other parts of speech of the same word family. Empty list if none.
- common_mistakes: real, common mix-ups or misuses (e.g. affect/effect, its/it's, literally). Empty list if none.
- Synonyms: 0 to 3, closest meanings first.
- If the input is not a real word, a typo, or gibberish: set valid to false and put a friendly message in "message" (include "Did you mean ...?" if there is a likely word). Leave other fields empty.
- MEDICINES AND DRUGS (prescription, over-the-counter, or illegal street drugs): give a plain, neutral definition of what it is and what it is used for or what kind of drug it is, nothing more. NEVER give doses, amounts, how to take or use it, how to get it, how to make it, street slang, or medical advice. Fact sentences must be about history or science (e.g. when it was discovered), never about using it. Leave common_mistakes empty unless it is a spelling or word mix-up. Add this to "noun_form_note" (after any other note): "Always talk to a doctor or pharmacist before taking any medicine."
- If the word is vulgar, a slur, or not family-friendly: set valid to false with the message "The Word Wizard keeps things family-friendly. Try another word!"
- Plain, warm language. No markdown except the **bold** markers.`;

export default async function handler(req, res) {
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  if (!originOk(req)) return res.status(403).json({ error: "Not allowed" });

  let word = ((req.body && req.body.word) || "").toString().trim();
  word = word.replace(/[^\p{L}\s'\-]/gu, "").replace(/\s+/g, " ").slice(0, 40).trim();
  if (!word) return res.status(400).json({ error: "Please enter a word." });

  if (!(await underLimit(req))) {
    return res.status(429).json({ error: "The Word Wizard needs a rest. Come back tomorrow for more words!" });
  }

  try {
    const result = await askClaude(SYSTEM, `Word: ${word}`, 1800);
    return res.status(200).json(result);
  } catch (e) {
    console.error("Word Wizard error", e);
    return res.status(500).json({ error: "The Wizard's wand fizzled. Please try again." });
  }
}
