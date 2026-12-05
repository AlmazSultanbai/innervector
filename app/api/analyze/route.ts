import Anthropic from '@anthropic-ai/sdk';
import { NextRequest, NextResponse } from 'next/server';
import { AI_MODEL, NO_THINKING, firstText } from '@/lib/aiModel';
import { createClient } from '@supabase/supabase-js';
import { AnalysisResult } from '@/lib/types';
import { saveAnalysis } from '@/lib/supabase';

export const maxDuration = 300; // Vercel Pro: up to 300s

const client = new Anthropic();


/** Check for existing identical profile before running Claude */
async function findExistingAnalysis(full_name: string, strengths: string[]): Promise<{ share_token: string; analysis: string } | null> {
  try {
    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
    );
    const name = full_name.trim().toLowerCase();
    const { data } = await supabase
      .from('analyses')
      .select('share_token, analysis, strengths')
      .ilike('full_name', name)
      .order('created_at', { ascending: false })
      .limit(5);
    if (!data) return null;
    const incomingKey = strengths.join(',');
    const match = data.find((row) => (row.strengths ?? []).join(',') === incomingKey);
    return match ? { share_token: match.share_token, analysis: match.analysis } : null;
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest) {
  try {
    const { strengths, lesserStrengths, lang = 'en', full_name = '', gallup_file_url } = await req.json();

    if (!strengths || !Array.isArray(strengths) || strengths.length < 5 || strengths.length > 10) {
      return NextResponse.json({ error: '5 to 10 strengths required' }, { status: 400 });
    }

    // Bottom-5 lesser themes — only present when a full-34 report was uploaded
    const lesser: string[] = Array.isArray(lesserStrengths)
      ? lesserStrengths.filter((s: string) => typeof s === 'string').slice(0, 5)
      : [];
    const hasLesser = lesser.length >= 3;

    const langInstruction =
      lang === 'ru'
        ? 'IMPORTANT: Respond ENTIRELY in Russian. Every single text value in the JSON must be written in Russian. Do not use any English words except for proper names of people and the dominantDomain field. CRITICAL: Every time you mention a CliftonStrengths theme name in the text, write it as: EnglishName (Русский перевод) — for example: "Self-Assurance (Уверенность)", "Futuristic (Будущее)", "Individualization (Индивидуализация)", "Strategic (Стратегия)", "Ideation (Генератор идей)", "Learner (Ученик)", "Deliberative (Осторожность)", "Competition (Конкуренция)", "Focus (Сосредоточенность)", "Achiever (Достижение)", "Activator (Катализатор)", "Adaptability (Приспособляемость)", "Analytical (Аналитик)", "Arranger (Организатор)", "Belief (Убеждение)", "Command (Распорядитель)", "Communication (Коммуникация)", "Connectedness (Взаимосвязанность)", "Consistency (Последовательность)", "Context (Контекст)", "Developer (Развитие)", "Discipline (Дисциплинированность)", "Empathy (Эмпатия)", "Harmony (Гармония)", "Includer (Включенность)", "Input (Вклад)", "Intellection (Мышление)", "Maximizer (Максимизатор)", "Positivity (Позитивность)", "Relator (Отношения)", "Responsibility (Ответственность)", "Restorative (Восстановление)", "Self-Assurance (Уверенность)", "Significance (Значимость)", "Woo (Обаяние)". Always show both: the English name first, then the Russian translation in parentheses.'
        : lang === 'ky'
        ? 'IMPORTANT: Respond ENTIRELY in Kyrgyz. Every single text value in the JSON must be written in Kyrgyz. Do not use any English words except for proper names of people and the dominantDomain field. CRITICAL: Every time you mention a CliftonStrengths theme name in the text, write it as: EnglishName (Кыргызча котормо) — for example: "Self-Assurance (Өз-өзүнө ишенүү)", "Futuristic (Болочокту көрүү)", "Individualization (Жекелештирүү)", "Strategic (Стратегиялык ой)", "Ideation (Идея жаратуу)", "Learner (Үйрөнүүчү)", "Deliberative (Этияттык)", "Competition (Атаандашуу)", "Focus (Топтолуу)", "Achiever (Жетишкендик)". Always show both: the English name first, then the Kyrgyz translation in parentheses.'
        : 'Respond entirely in English.';

    // ── Duplicate check before calling Claude ──────────────────────────────
    const existing = await findExistingAnalysis(full_name, strengths);
    if (existing) {
      try {
        const cleaned = existing.analysis.trim()
          .replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '');
        const cached: AnalysisResult = JSON.parse(cleaned);
        // If the new request includes lesser themes but the cached version doesn't have
        // lesserTalents — bypass cache so we generate a richer analysis this time.
        const cachedHasLesser = !!cached.lesserTalents;
        if (hasLesser && !cachedHasLesser) {
          console.info(`ℹ Cache miss for "${full_name}" — regenerating with lesser themes`);
        } else {
          console.info(`ℹ Duplicate profile for "${full_name}" — returning cached analysis`);
          return NextResponse.json({ ...cached, share_token: existing.share_token });
        }
      } catch {
        // If cached JSON is broken, fall through to re-generate
      }
    }

    const rankedList = strengths.map((s: string, i: number) => `  ${i + 1}. ${s}`).join('\n');
    const lesserList = hasLesser ? lesser.map((s: string) => `  - ${s}`).join('\n') : '';

    const prompt = `You are a world-class Gallup CliftonStrengths coach and organizational psychologist with 20+ years of experience. You give profound, highly specific, non-generic insights.

The user's CliftonStrengths profile (ranked from strongest to weakest):
${rankedList}
${hasLesser ? `\nTheir LESSER themes (bottom of the full-34 report — ranks ~30-34, "who they are NOT"):\n${lesserList}` : ''}

${langInstruction}

${hasLesser ? `GALLUP METHODOLOGY ON LESSER THEMES (follow it precisely):
- Lesser themes are NOT weaknesses to fix and will never become strengths. They simply describe patterns this person rarely uses.
- A weakness can only be managed THROUGH one's strengths — never from a deficit. Management strategies: (1) complementary partnership with someone strong there, (2) delegation, (3) a simple system/routine to get "just good enough", (4) compensate using a dominant talent.
- Lesser themes also influence HOW the person expresses their top 5 — name that interaction concretely.
- Do NOT moralize or tell them to "work on" these. Frame as awareness + smart management.` : ''}

Analyze this specific combination deeply. Be concrete, personal, and insightful — avoid generic platitudes. Reference the actual strengths by name in your analysis.

Respond ONLY with a valid JSON object using this exact structure (no markdown, no code fences, no explanation outside the JSON):
{
  "talentDNA": "A vivid, specific one-sentence description of this person's unique talent fingerprint that references their actual top strengths",
  "dominantDomain": "Executing|Influencing|Relationship Building|Strategic Thinking",
  "domainReason": "A specific explanation of why this domain dominates given their exact combination — mention strength names",
  "strengthsInteraction": "2-3 rich sentences explaining how these specific strengths amplify, tension-balance, and complement each other in practice. Be concrete.",
  "superpower": "Their single most distinctive edge — a sharp one-sentence statement that would resonate deeply with this person",
  "blindSpots": [
    "A specific blind spot that emerges from their top strengths — concrete and actionable",
    "A second distinct blind spot with a practical implication",
    "A third blind spot, ideally showing an internal tension between two of their strengths"
  ],
  "famousPeople": [
    {
      "name": "Full Name",
      "field": "Their primary field or role",
      "whyMatch": "2 sentences specifically connecting their known behaviors/style to this strengths profile",
      "achievement": "One concrete achievement that clearly reflects the shared strengths pattern"
    }
  ],
  "careers": [
    {
      "title": "Specific Career or Role Title",
      "whyFits": "2 sentences connecting specific strengths from their profile to why this career is a natural fit",
      "firstStep": "A single concrete, actionable first step they can take this week"
    }
  ],
  "idealPartners": [
    {
      "type": "A short evocative label for this partner archetype, e.g. 'The Analytical Challenger'",
      "topStrengths": ["Strength1", "Strength2", "Strength3"],
      "whyComplement": "2 sentences explaining precisely why this person's strengths fill the gaps or amplify this profile — be specific about which strengths interact",
      "dynamicInAction": "One vivid, concrete real-work scenario showing how this duo operates together"
    }
  ],
  "combinations": [
    {
      "type": "signature",
      "name": "A memorable label for the top-3 combination",
      "talents": ["Talent1", "Talent2", "Talent3"],
      "mechanism": "Exactly how these 3 amplify each other — 2 sentences, name the talents explicitly",
      "atItsBest": "One sharp sentence: what this looks like when firing perfectly",
      "whenItBackfires": "One sharp sentence: the specific failure mode",
      "rarity": "qualitative label only: Ярко выражено / Заметно / Тонко (or Strong / Moderate / Subtle) — NEVER a population statistic"
    },
    {
      "type": "hidden",
      "name": "A memorable label for a talent #4-7 paired with a top-3",
      "talents": ["TopTalent", "Mid-rangeTalent"],
      "mechanism": "How this specific pair amplifies each other — 2 sentences",
      "atItsBest": "One sharp sentence",
      "whenItBackfires": "One sharp sentence",
      "rarity": "qualitative label only: Ярко выражено / Заметно / Тонко (or Strong / Moderate / Subtle) — NEVER a population statistic"
    },
    {
      "type": "tension",
      "name": "A memorable label for the conflicting pair",
      "talents": ["Talent1", "Talent2"],
      "mechanism": "Exactly how these two create internal tension — 2 sentences",
      "atItsBest": "One sharp sentence: when the tension becomes productive",
      "whenItBackfires": "One sharp sentence: when it causes paralysis or conflict",
      "rarity": "qualitative label only: Ярко выражено / Заметно / Тонко (or Strong / Moderate / Subtle) — NEVER a population statistic"
    },
    {
      "type": "sleeper",
      "name": "A memorable label for the unexpected pair most people miss",
      "talents": ["Talent1", "Talent2"],
      "mechanism": "Why this surprising pair is actually powerful — 2 sentences",
      "atItsBest": "One sharp sentence",
      "whenItBackfires": "One sharp sentence",
      "rarity": "qualitative label only: Ярко выражено / Заметно / Тонко (or Strong / Moderate / Subtle) — NEVER a population statistic"
    }
  ]${hasLesser ? `,
  "lesserTalents": {
    "summary": "2-3 sentences: what these bottom themes reveal about who this person is NOT, and how that very absence shapes the way they express their TOP 5 (be concrete, name themes).",
    "themes": [
      { "name": "exact lesser theme name", "risk": "1-2 sentences: a specific situation where this lesser theme can quietly get in the way", "manage": "1-2 sentences: how to manage it THROUGH a named top strength — partner, delegate, build a system, or compensate. Reference an actual top theme." }
    ],
    "forTopTalents": "2-3 sentences: how consciously managing/delegating these lesser themes frees the person to spend more time in their dominant talents — i.e. the bottom protects and amplifies the top."
  }` : ''}
}

Rules:${hasLesser ? `
- "lesserTalents.themes" must contain exactly the ${lesser.length} lesser themes provided above, in the same order. Use their exact names. For each, "manage" MUST reference a real top strength from the profile (management only works through strengths). Never tell them to "fix" or "develop" a lesser theme.` : ''}
- "dominantDomain" must be exactly one of: Executing, Influencing, Relationship Building, Strategic Thinking
- Return exactly 3 famous people, exactly 3 careers, and exactly 3 idealPartners
- "rarity" must be a qualitative label only (Strong/Moderate/Subtle). NEVER invent population statistics like "1 in 100 people" — we have no frequency data; fabricated stats destroy credibility.
- Famous people must be real figures whose strengths genuinely match — but AVOID the obvious AI defaults (Steve Jobs, Elon Musk, Oprah Winfrey, Bill Gates, Jeff Bezos). Pick less predictable but precise matches; the surprise of recognition is more valuable than fame.
- Careers: frame each as a DIRECTION TO EXPLORE, not a verdict ("you could thrive in…", not "you must become…").
- Careers should span different industries/contexts
- idealPartners must be distinct archetypes covering different domains — no two should be from the same CliftonStrengths domain
- idealPartners topStrengths must be valid CliftonStrengths names from the 34 themes
- combinations must have exactly 4 items: one of each type (signature, hidden, tension, sleeper)
- combinations talents must be valid CliftonStrengths names actually present in the user's profile
- Every insight must reference the actual strength names provided`;

    const message = await client.messages.create({
      model: AI_MODEL,
      // Sonnet 5.5 tokenizer uses ~30% more tokens for the same text — 8192 truncated the plan JSON
      max_tokens: 16000,
      thinking: NO_THINKING,
      system: 'You are a Gallup-certified CliftonStrengths Master Coach. You give deeply personalized, non-generic strength analysis. Always respond with valid JSON only — no markdown fences, no text before or after the JSON object.',
      messages: [{ role: 'user', content: prompt }],
    });

    const text = firstText(message.content);
    if (text === null) {
      return NextResponse.json({ error: 'Unexpected response type' }, { status: 500 });
    }

    // Strip any accidental markdown fences before parsing
    const cleaned = text.trim().replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '');
    const result: AnalysisResult = JSON.parse(cleaned);

    // Generate unique share token for client link
    const share_token = crypto.randomUUID();

    // Save to Supabase — skips insert if identical record already exists
    const { error: saveError, share_token: finalToken, duplicate } = await saveAnalysis({
      username: 'vector',
      full_name,
      strengths,
      lang,
      analysis: cleaned,
      created_at: new Date().toISOString(),
      share_token,
      ...(gallup_file_url ? { gallup_file_url } : {}),
    });
    if (saveError) {
      console.error('⚠ Analysis completed but failed to save to history:', saveError);
    }
    if (duplicate) {
      console.info(`ℹ Duplicate analysis skipped for "${full_name}" — returning existing record`);
    }

    return NextResponse.json({ ...result, share_token: finalToken ?? share_token });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('Analyze error:', msg);
    return NextResponse.json({ error: 'Analysis failed', detail: msg }, { status: 500 });
  }
}
