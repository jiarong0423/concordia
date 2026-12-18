/**
 * Forge LLMs (Atlassian-hosted Claude): `chat` as service/autoChair.js calls it. `@forge/llm` is imported lazily so tests never load it.
 * A failed import or call throws; the AI chair then leaves the meeting to the convener (it never blocks one).
 */
export function createForgeLlm() {
  let sdk = null;
  return {
    async chat(prompt) {
      sdk ??= await import('@forge/llm');
      return sdk.chat(prompt);
    },
  };
}
