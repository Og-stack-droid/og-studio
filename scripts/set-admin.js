'use strict';
// Create or reset the admin account:   ADMIN_PASSWORD='new-password' npm run set-admin
// Unlock after too many failed logins:  npm run unlock-admin
const cfg = require('../lib/config');
const { get, run } = require('../lib/db');
const sec = require('../lib/security');

(async () => {
  const unlock = process.argv.includes('--unlock');
  const a = get('SELECT * FROM admins WHERE username=?', cfg.ADMIN_USERNAME);
  if (unlock) {
    if (!a) {
      console.error('No such admin.');
      process.exit(1);
    }
    run('UPDATE admins SET failed_logins=0, locked_until=0 WHERE id=?', a.id);
    console.log(`Unlocked "${a.username}".`);
    return;
  }
  const pw = process.env.ADMIN_PASSWORD || cfg.ADMIN_PASSWORD;
  const problem = sec.passwordProblem(pw || '', cfg.ADMIN_USERNAME);
  if (problem || pw.length < 10) {
    console.error('Password rejected: ' + (problem || 'use at least 10 characters'));
    process.exit(1);
  }
  const hash = await sec.hashPassword(pw);
  if (a) {
    run('UPDATE admins SET pass_hash=?, failed_logins=0, locked_until=0 WHERE id=?', hash, a.id);
    run("DELETE FROM sessions WHERE kind='admin'");
    console.log(`Password updated for "${a.username}"; all admin sessions signed out.`);
  } else {
    run(
      'INSERT INTO admins(username,pass_hash,created_at) VALUES (?,?,?)',
      cfg.ADMIN_USERNAME,
      hash,
      Date.now()
    );
    console.log(`Admin "${cfg.ADMIN_USERNAME}" created.`);
  }
})();
