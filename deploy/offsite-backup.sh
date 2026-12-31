#!/bin/sh
# Copy the nightly database snapshots off this server. Edit DEST, then run from cron: 30 3 * * * /opt/og-studio/deploy/offsite-backup.sh
# Examples of DEST: user@backup-host:/srv/og-backups/   (rsync over SSH)
DEST="user@backup-host:/srv/og-backups/"
rsync -a --delete-after /opt/og-studio/backups/ "$DEST"
