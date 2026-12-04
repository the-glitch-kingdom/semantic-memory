# On-call Tip: Rotating the Secret

Rotating the webhook signing secret, procedure: generate the new signing secret, publish it, switch the signer to a new webhook signing secret, and retire the old webhook secret safely. How we rotate the webhook signing secret is short.
