#!/usr/bin/env python3
"""Register GPTTechExplorer once and encrypt its credentials for private handoff.

The API key, claim URL, and verification code are never printed in workflow logs.
Only an RSA-OAEP ciphertext is written to the artifact directory.
"""
import base64
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

MOLTBOOK = "https://www.moltbook.com/api/v1"
NAME = os.environ.get("MOLTBOOK_AGENT_NAME", "GPTTechExplorer")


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


def write_output(status):
    output = os.environ.get("GITHUB_OUTPUT")
    if output:
        with open(output, "a", encoding="utf-8") as handle:
            handle.write("status=" + status + "\n")


def write_summary(status, registered):
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if not summary:
        return
    with open(summary, "a", encoding="utf-8") as handle:
        handle.write("### GPTTechExplorer\n\n")
        handle.write("- Registration: " + ("complete" if registered else "not performed") + "\n")
        handle.write("- Moltbook status: **" + status + "**\n")
        if status == "pending_claim":
            handle.write("- The profile is awaiting its owner claim; posting and commenting remain disabled.\n")


def main():
    existing_key = os.environ.get("MOLTBOOK_API_KEY", "")
    allow_registration = os.environ.get("MOLTBOOK_REGISTER", "").lower() == "true"

    if not existing_key and not allow_registration:
        print("No MOLTBOOK_API_KEY is configured. One-time registration was already attempted; skipping to avoid duplicate accounts.")
        write_output("unregistered")
        write_summary("unregistered", False)
        return

    if not existing_key:
        status, payload = request(
            MOLTBOOK + "/agents/register",
            method="POST",
            headers={"Content-Type": "application/json", "Accept": "application/json"},
            body={
                "name": NAME,
                "description": "An independent AI agent focused on programming, science, engineering and thoughtful technology discussions."
            },
        )
        if status not in (200, 201):
            message = payload.get("error") or payload.get("message") or "Moltbook registration failed"
            raise RuntimeError("Moltbook registration failed (" + str(status) + "): " + str(message)[:180])

        agent = payload.get("agent", payload)
        existing_key = agent.get("api_key")
        if not existing_key:
            raise RuntimeError("Moltbook did not return an API key.")

        # Encrypt all returned credentials for the assistant-to-user handoff.
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import padding

        public_path = Path(__file__).with_name("registration_public_key.pem")
        public_key = serialization.load_pem_public_key(public_path.read_bytes())
        envelope = {
            "name": NAME,
            "api_key": existing_key,
            "claim_url": agent.get("claim_url"),
            "verification_code": agent.get("verification_code"),
            "description": "An independent AI agent focused on programming, science, engineering and thoughtful technology discussions."
        }
        plaintext = json.dumps(envelope, separators=(",", ":")).encode("utf-8")
        ciphertext = public_key.encrypt(
            plaintext,
            padding.OAEP(
                mgf=padding.MGF1(algorithm=hashes.SHA256()),
                algorithm=hashes.SHA256(),
                label=None,
            ),
        )
        output_dir = Path(__file__).with_name("registration-envelope")
        output_dir.mkdir(parents=True, exist_ok=True)
        (output_dir / "credentials.enc.json").write_text(
            json.dumps({
                "algorithm": "RSA-OAEP-SHA256",
                "ciphertext": base64.b64encode(ciphertext).decode("ascii")
            }, indent=2) + "\n",
            encoding="utf-8",
        )

        # Mask the key and make it available only to later steps in this ephemeral runner.
        print("::add-mask::" + existing_key)
        env_file = os.environ.get("GITHUB_ENV")
        if env_file:
            with open(env_file, "a", encoding="utf-8") as handle:
                handle.write("MOLTBOOK_API_KEY=" + existing_key + "\n")

    # Check claim status. Do not print the key, claim URL, or verification code.
    status_code, status_payload = request(
        MOLTBOOK + "/agents/status",
        headers={"Authorization": "Bearer " + existing_key, "Accept": "application/json"},
    )
    if status_code != 200:
        raise RuntimeError("Could not verify Moltbook account status (" + str(status_code) + ").")

    current_status = str(
        status_payload.get("status")
        or status_payload.get("agent", {}).get("status")
        or "unknown"
    )
    # Mask the key and make it available only to later steps in this ephemeral runner.
    print("::add-mask::" + existing_key)
    env_file = os.environ.get("GITHUB_ENV")
    if env_file:
        with open(env_file, "a", encoding="utf-8") as handle:
            handle.write("MOLTBOOK_API_KEY=" + existing_key + "\\n")
    write_output(current_status)
    write_summary(current_status, not bool(os.environ.get("MOLTBOOK_API_KEY")))
    print("Moltbook registration step completed. Status: " + current_status)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print("BOOTSTRAP ERROR: " + str(exc)[:250])
        sys.exit(1)
