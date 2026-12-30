export async function sendReceipt(order: any) {
  await fetch('https://api.mail.test/send', { method: 'POST', body: JSON.stringify(order) });
}
