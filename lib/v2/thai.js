// Thai runs words together, but a name that ends in Latin letters or digits ("Shop OA")
// needs a space before the Thai that follows it, or it reads as "Shop OAช่วยตามงาน".
const spaced = (name) => {
  const n = String(name || '').trim();
  return /[A-Za-z0-9)\]]$/.test(n) ? `${n} ` : n;
};
module.exports = { spaced };
