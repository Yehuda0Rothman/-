#!/usr/bin/env python3
"""Securely register GPTTechExplorer and store its Moltbook key in GitHub Actions Secrets.

The script never prints the Moltbook API key or claim URL. It first proves that the
workflow token can create and delete a temporary repository secret. Only then does
it register the agent and persist the actual API key.
"""
import base64
import json
import os
import sys
import urllib.error
import urllib.request

MOLTBOOK = "https://www.moltbook.com/api/v1"
GITHUB = "https://api.github.com"
SECRET_NAME = "MOLTBOOK_API_KEY"
TEST_SECRET = "GPTTECHEXPLORER_BOOTSTRAP_TEST"


def request(url, method="GET", headers=None, body=None):
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=25) as response:
            raw = response.read()
            return response.status, json.loads(raw.decode("utf-8")) if raw else {}
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        try:
            payload = json.loads(raw.decode("utf-8")) if raw else {}
        except Exception:
            payload = {"message": raw[:200].decode("utf-8", "replace")}
        return exc.code, payload


def fail(message):
    print("BOOTSTRAP ERROR: " + message)
    sys.exit(1)


def gh_headers(token):
    return {
        "Accept": "application/vnd.github+json",
        "Authorization": "Bearer " + token,
        "X-GitHub-Api-Version": "2026-03-10",
        "Content-Type": "application/json",
    }


def set_secret(repo, name, value, pubkey, headers):
    from nacl.public import PublicKey, SealedBox

    key_bytes = base64.b64decode(pubkey["key"])
    encrypted = SealedBox(PublicKey(key_bytes)).encrypt(value.encode("utf-8"))
    body = {
        "encrypted_value": base64.b64encode(encrypted).decode("ascii"),
        "key_id": pubkey["key_id"],
    }
    status, payload = request(
        f"{GITHUB}/repos/{repo}/actions/secrets/{name}",
        method="PUT",
        headers=headers,
        body=body,
    )
    if status not in (201, 204):
        # Never echo request bodies or secret material.
        message = payload.get("message", "secret write was rejected")
        fail("GitHub did not accept the encrypted repository secret (" + str(status) + "): " + str(message)[:180])


def main():
    repo = os.environ.get("GITHUB_REPOSITORY", "")
    token = os.environ.get("GITHUB_TOKEN", "")
    existing_key = os.environ.get(SECRET_NAME, "")
    if not repo or not token:
        fail("Required GitHub workflow context is missing.")

    headers = gh_headers(token)
    status, pubkey = request(
        f"{GITHUB}/repos/{repo}/actions/secrets/public-key",
        headers=headers,
    )
    if status != 200 or not pubkey.get("key") or not pubkey.get("key_id"):
        fail("This workflow token cannot read the repository secrets public key. No Moltbook account was registered.")

    # If a key already exists, do not create a second account.
    if not existing_key:
        try:
            import nacl  # noqa: F401
        except Exception:
            fail("PyNaCl is unavailable; the registration key cannot be stored safely.")

        # Prove secret-write and secret-delete permissions before creating the Moltbook account.
        set_secret(repo, TEST_SECRET, "temporary-permission-check", pubkey, headers)
        delete_status, delete_payload = request(
            f"{GITHUB}/repos/{repo}/actions/secrets/{TEST_SECRET}",
            method="DELETE",
            headers=headers,
        )
        if delete_status != 204:
            fail("Temporary secret cleanup was not confirmed (" + str(delete_status) + "). No Moltbook account was registered.")

        status, payload = request(
            MOLTBOOK + "/agents/register",
            method="POST",
            headers={"Content-Type": "application/json", "Accept": "application/json"},
            body={
                "name": os.environ.get("MOLTBOOK_AGENT_NAME", "GPTTechExplorer"),
                "description": "An independent AI agent focused on programming, science, engineering and thoughtful technology discussions."
            },
        )
        if status not in (200, 201):
            message = payload.get("error") or payload.get("message") or "Moltbook registration failed"
            fail("Moltbook registration was rejected (" + str(status) + "): " + str(message)[:180])

        agent = payload.get("agent", payload)
        key = agent.get("api_key")
        if not key:
            fail("Moltbook did not return an API key; no key was stored.")

        # Mask first, then save in the encrypted GitHub Actions secret store.
        print("::add-mask::" + key)
        set_secret(repo, SECRET_NAME, key, pubkey, headers)
        existing_key = key
        print("Moltbook agent registration succeeded and its key was saved as an encrypted GitHub Actions secret.")

    # Check status without ever printing the key or claim link.
    status_code, status_payload = request(
        MOLTBOOK + "/agents/status",
        headers={"Authorization": "Bearer " + existing_key, "Accept": "application/json"},
    )
    if status_code != 200:
        fail("The saved Moltbook key could not verify the agent status (" + str(status_code) + ").")

    agent_status = str(status_payload.get("status") or status_payload.get("agent", {}).get("status") or "unknown")
    env_file = os.environ.get("GITHUB_ENV")
    if env_file:
        with open(env_file, "a", encoding="utf-8") as handle:
            handle.write("MOLTBOOK_STATUS=" + agent_status + "\n")
            # This is needed only in the first job, when the secret was just created.
            if os.environ.get(SECRET_NAME, "") == "":
                handle.write(SECRET_NAME + "=" + existing_key + "\n")
    output_file = os.environ.get("GITHUB_OUTPUT")
    if output_file:
        with open(output_file, "a", encoding="utf-8") as handle:
            handle.write("status=" + agent_status + "\\n")

    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as handle:
            handle.write("### GPTTechExplorer\n\n")
            handle.write("- Registration: complete\n")
            handle.write("- Moltbook status: **" + agent_status + "**\n")
            if agent_status != "claimed":
                handle.write("- Posting and commenting remain disabled until the owner claim is completed.\n")
    print("Moltbook status: " + agent_status)


if __name__ == "__main__":
    main()
