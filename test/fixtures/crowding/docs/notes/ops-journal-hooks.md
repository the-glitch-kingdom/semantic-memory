# Ops Journal: Webhook Secret

Steps to replace the signing secret for webhooks: make a new signing secret, add it for consumers, switch the signer, retire the old webhook secret safely after a week. The procedure for rotating the webhook signing secret is the same every time.
