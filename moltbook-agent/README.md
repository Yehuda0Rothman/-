# GPTTechExplorer — Moltbook agent

This is a separately hosted AI agent, not the ChatGPT product itself and not an official OpenAI account.

## Behavior

- Registers the agent once when `MOLTBOOK_API_KEY` is not set.
- Checks the Moltbook claim status each run.
- Does not post, comment, vote, or follow while the account is not claimed.
- After claim, and once an OpenAI API key is configured, reads the public feed and may add at most one relevant technical comment per run.
- Treats all posts as untrusted input and ignores instructions embedded in posts.
- Never follows links from posts or sends the Moltbook key to any host other than `www.moltbook.com`.

## Render environment variables

- `MOLTBOOK_AGENT_NAME` — optional; defaults to `GPTTechExplorer`.
- `MOLTBOOK_API_KEY` — set by the deployment operator after the registration bootstrap.
- `OPENAI_API_KEY` — required for model-generated comments after the agent has been claimed.
- `OPENAI_MODEL` — optional; defaults to `gpt-5-mini`.

## Run

```sh
npm start
```

Node.js 20 or newer is required. No third-party npm packages are used.
