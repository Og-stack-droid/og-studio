'use strict';
// Admin roles.
// owner: everything.
// manager: runs the shop, but cannot change settings, read the audit log or manage staff.
// staff: handles orders only (orders, returns, stock counts, inbox) and can look at the catalogue and customers.
const ALWAYS = [/^\/api\/admin\/(login|logout|me|password|2fa\/(setup|enable|disable))$/];
const STAFF = [
  [
    'GET',
    /^\/api\/admin\/(orders|orders\/\d+|products|products\/\d+|inventory|categories|users|users\/\d+|returns|messages|carts|reviews|ship-zones|overview)$/,
  ],
  ['PATCH', /^\/api\/admin\/orders\/\d+\/(status|payment)$/],
  ['PATCH', /^\/api\/admin\/variants\/\d+$/],
  ['PATCH', /^\/api\/admin\/(messages|returns)\/\d+$/],
];
const MANAGER_DENY = [
  /^\/api\/admin\/staff/,
  /^\/api\/admin\/audit/,
  /^\/api\/admin\/backups/,
  /^\/api\/admin\/outbox/,
  /^\/api\/admin\/settings$/,
  /^\/api\/admin\/export\/users/,
];
function allowed(role, method, pathname) {
  if (ALWAYS.some((r) => r.test(pathname))) return true;
  if (role === 'owner') return true;
  if (role === 'manager')
    return (
      !MANAGER_DENY.some((r) => r.test(pathname)) ||
      (method === 'GET' && /^\/api\/admin\/settings$/.test(pathname))
    );
  if (role === 'staff')
    return STAFF.some(
      ([m, r]) => (m === method || (m === 'GET' && method === 'HEAD')) && r.test(pathname)
    );
  return false;
}
module.exports = { allowed, ROLES: ['owner', 'manager', 'staff'] };
