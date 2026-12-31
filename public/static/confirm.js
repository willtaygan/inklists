// The page an emailed link opens to confirm an address. It is not part of the copy that a device keeps (sw.js), because the
// first time after an upgrade that copy is still the old one, and may not know what the link is for.
// A tap is asked for, because some mail programs open links by themselves to look at them.
const [title, words, error, yes, on] = ['title', 'words', 'error', 'yes', 'on'].map(id => document.getElementById(id));
yes.addEventListener('click', async () => {
  yes.disabled = true; error.textContent = '';
  let r;
  try {
    const a = await fetch('/api/v1/email/confirm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: location.hash.slice(1) }), signal: AbortSignal.timeout(15000) });
    r = { status: a.status, ...await a.json() };
  } catch { r = { message: 'There is no connection. Try again when you have a signal.' }; }
  yes.disabled = false;
  if (r.ok) { title.textContent = 'Thank you'; words.textContent = `${r.email} is confirmed for ${r.name}.`; } else error.textContent = r.message;
  if (r.ok || r.status === 410) { yes.hidden = true; words.hidden = !r.ok; on.hidden = false; }
});
addEventListener('hashchange', () => location.reload()); // another link, opened in the same tab
