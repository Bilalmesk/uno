// The two accounts' ids. They are deliberately not derived from anything: a case
// that needs to know which account it is looking at reads them here.
module.exports = {
  A: { profile: 'primary', self: 30, scope: 'a'.repeat(32) },
  // A profile id the switcher will render: it keeps only 'primary' and 32 hex
  // characters, so a readable id like 'second' is filtered out and the row the
  // case needs never exists.
  B: { profile: 'b'.repeat(32), self: 31, scope: 'c'.repeat(32) },
};
