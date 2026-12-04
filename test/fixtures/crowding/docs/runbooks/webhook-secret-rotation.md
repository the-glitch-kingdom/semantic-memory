# Webhook Signature Key Rotation

This runbook is the full procedure for replacing the key that signs outgoing webhook deliveries. Follow it in order; each section ends with a check.

## Before you start

Pick a quiet window. Consumers verify the signature of every delivery, so the old and the new key must both be accepted for a while. Tell the integrations channel which window you picked.

## Generate the new key

Create the new key in the vault under the name `hooks/signing/next`. It must be at least 32 random bytes, base64 encoded. Never reuse a key from another environment.

## Publish it to consumers

Add the new key to the consumer verification list so deliveries signed with either key are accepted. Keep the old key in the list. Confirm with two test deliveries that both signatures verify.

## Switch the signer

Point the signer at `hooks/signing/next`, redeploy the dispatcher, and watch the delivery dashboard for failed verifications for fifteen minutes. A failure rate above one percent means roll back to the old key.

## Retire the old key

After seven days with no failures, remove the old key from the consumer list and delete `hooks/signing/current`. Rename `hooks/signing/next` to `hooks/signing/current`.

## Rollback

If anything fails during the switch, point the signer back at `hooks/signing/current` and redeploy the dispatcher. Nothing else needs to change.
