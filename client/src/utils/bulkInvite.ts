export type InviteRole = 'member' | 'manager' | 'guest' | 'admin';
const ROLES = new Set<InviteRole>(['member', 'manager', 'guest', 'admin']);

export function parseBulkInviteText(text: string, defaultRole: InviteRole) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [contactRaw, roleRaw] = line.split(/[,;\t]/).map((part) => part.trim());
      const role = (ROLES.has(roleRaw?.toLowerCase() as InviteRole) ? roleRaw.toLowerCase() : defaultRole) as InviteRole;
      const contact = contactRaw || '';
      return contact.includes('@') ? { email: contact, role_key: role } : { phone: contact, role_key: role };
    });
}
