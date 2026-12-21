/** Pre-written answers for the browser-only demo, so asking, explaining and follow-ups feel real without any AI call. */
export const DEMO_AI_FOOTER = "Demo preview — self-host with your own Gemini API key for live answers.";

type Entry = { match: RegExp; answer: string };

const PASSAGES: Entry[] = [
  { match: /truth universally acknowledged/i, answer: "Austen opens with a joke told straight-faced. Everyone repeats that a rich single man must want a wife, but the next chapters show the opposite: it is the families around him who want the match. The sentence sounds like a law of nature, yet it really describes what the neighbours hope for." },
  { match: /tolerable/i, answer: "Darcy dismisses Elizabeth after one glance, calling her merely tolerable. His careless remark, overheard by Elizabeth, plants the prejudice that shapes how she sees him for much of the novel." },
  { match: /forgive his pride/i, answer: "Elizabeth admits that her dislike of Darcy began as wounded pride. His slight at the ball hurt her vanity, so she judged him harshly afterwards. It is a small, honest confession that her own pride shaped what she saw." },
  { match: /unfavourable idea/i, answer: "Elizabeth is weighing first impressions. Something in Darcy's manner makes her resist the bad reports about him, a hint that her judgement is more open than her wounded pride suggests." },
  { match: /margin mode|ink becomes|pencil/i, answer: "This step describes Margin Mode: you write or underline on the page, and when you leave Margin Mode the ink is turned into highlights in your Vault. Handwritten notes are read and saved beside the passage they point to." },
  { match: /save to vault|real books|full epub/i, answer: "Anything you keep while reading, from an EPUB, a PDF or a web article, goes into the same Vault, with the source and your comment attached." },
  { match: /follow-up|ask a question|questions right inside/i, answer: "You can ask about any selected sentence without leaving the page. The answer appears beside the text, you can ask follow-ups under it, and Save to Vault keeps the passage and the answer together." },
  { match: /hashtag|unlinked|#ideas/i, answer: "Every #hashtag is a page. Notes that carry the tag are linked to it, and notes that simply mention the word appear under Unlinked, so related ideas are easy to find and connect." },
  { match: /focus is the decision|attention/i, answer: "The sentence separates focus from effort: attention, not time spent, is what makes reading stick." },
];

const FOLLOWUPS: Entry[] = [
  { match: /simpl|short|brief/i, answer: "In short: the passage says more than it first seems, and the surrounding story shows why it matters." },
  { match: /why/i, answer: "Because the author is setting up a contrast. What the characters say here is not quite what they will come to believe, and that gap drives what happens next." },
  { match: /example/i, answer: "For example, a friend might say everyone wants a holiday, when really it is the friend who does. The stated rule reveals the speaker more than the world." },
];

function clip(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > 160 ? t.slice(0, 160).trim() + "…" : t;
}

export function demoAnswer(body: { intent?: string; selectedText?: string; question?: string; bookTitle?: string }): string {
  const selected = (body.selectedText || "").trim();
  const question = (body.question || "").trim();
  const intent = body.intent || "";
  const haystack = selected + " " + question;
  let answer: string | undefined;
  if (intent === "followup") answer = FOLLOWUPS.find((f) => f.match.test(question))?.answer;
  if (!answer) answer = PASSAGES.find((p) => p.match.test(haystack))?.answer;
  if (!answer) {
    const quote = selected ? "“" + clip(selected) + "”" : "this passage";
    if (intent === "followup") {
      answer = "Good follow-up" + (question ? " (“" + clip(question) + "”)" : "") + ". Look at what the speaker wants in " + quote + " and how the lines around it support or undercut that. The most useful reading usually comes from that tension.";
    } else if (question) {
      answer = "About “" + clip(question) + "”: the answer starts in " + quote + ". Notice who is speaking, what they assume, and what the surrounding lines add. Reading the sentence against its context usually answers the question.";
    } else if (intent === "example") {
      answer = "Here is one way to use the idea in " + quote + ": think of a moment when someone repeated a common opinion without checking it, and compare it with what they actually did.";
    } else if (intent === "author" || intent === "who") {
      answer = "This refers to a person connected with " + quote + ". The surrounding lines usually show who they are and how they relate to the main characters.";
    } else if (intent === "learn") {
      answer = quote + " connects to a bigger theme: how people form opinions, and how those opinions change once they know more.";
    } else {
      answer = "In plain words, " + quote + " makes a point that the surrounding lines develop. Look at who is speaking and what they want, and the meaning becomes clearer.";
    }
  }
  return answer + "\n\n" + DEMO_AI_FOOTER;
}
