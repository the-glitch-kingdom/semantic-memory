# Deploy Checklist

Run the migrations, deploy the backend, then the workers. Watch the error dashboard for ten minutes after each step. Roll back with the previous image tag.

## Database changes

Migrations must be backwards compatible with the previous release for one deploy.
