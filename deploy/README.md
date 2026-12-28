# Automatic deploys

Push to main in `SanchakGarg/pretty-print`, and it goes live on the server.
`.github/workflows/sync-upstream.yml` does it, running in the fork
`Makerspace-Ashoka/pretty-print`:

1. **sync** moves the fork's main up to this repo's. It never merges, so the
   fork stays an exact copy. It is set to run every 5 minutes; GitHub often
   starts scheduled runs late. To sync now: the fork's Actions > Sync with the
   original repo > Run workflow.
2. **deploy** runs when main moved, on the server's own GitHub runner, and
   starts `pretty-print-deploy.service`: build, back up the database to
   `backups/`, restart what changed, wait until healthy. If something is
   slicing or being sent to a printer it waits, up to an hour.

Commit only in the original repo. If the fork gets a commit of its own, sync
stops with an error until it is removed: on the fork's page, Sync fork >
Discard commits.

If GitHub refuses a sync because the workflow file itself changed, press Sync
fork > Update branch on the fork's page.

In the original repo the workflow is switched off (Actions > Disable workflow).

## Keeping the runner safe

The repo is public, so the runner must never run code from a pull request:

- it runs as `gh-runner`, with no Docker access; as root it can only start the
  deploy service (`/etc/sudoers.d/gh-runner`)
- `/usr/local/sbin/gh-runner-job-check.sh` runs before every job and refuses
  anything but this workflow on the fork's main. Renaming the workflow file
  means changing it there too
- the fork asks for approval before running workflows from outside
  contributors: keep that on, and don't approve ones you haven't read

## On the server

    journalctl -u pretty-print-deploy -n 50            # what it did
    systemctl start pretty-print-deploy                # deploy now if there is something new
    /root/pretty-print/deploy/auto-deploy.sh --force   # deploy again, also after a failed one
    systemctl status 'actions.runner.*'                # the runner

To pause deploys, disable the workflow in the fork's Actions.
