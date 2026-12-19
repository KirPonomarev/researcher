// Only account snapshots are available. Never attribute a movement to a guest.
const cell = 'portfolio/expenses';
const interval = 5 * 60_000;
const hour = 3600_000;
// Alert on a fall from the highest observed balance within the last hour.
// These are independent warning thresholds, not exchange rates or spending caps.
const thresholds = { USD:1, CNY:7 };
const amount = (value, currency) => value.toFixed(2).replace('.', ',') + ' ' + currency;
const due = (now, last, period) => last == null || now < last || now - last >= period;

function balances(data) {
  const result = {};
  if (Array.isArray(data?.balance_infos)) for (const row of data.balance_infos) {
    const raw = row?.total_balance;
    if (Object.hasOwn(thresholds, row?.currency) && typeof raw === 'string' &&
        /^-?\d+(?:\.\d+)?$/.test(raw) && Number.isFinite(Number(raw))) result[row.currency] = Number(raw);
  }
  return result;
}

function changes(history) {
  return Object.entries(history.at(-1).values).map(([currency, value]) => {
    const peak = Math.max(...history.map(row => row.values[currency] ?? value));
    return { currency, value, drop:Number((peak - value).toFixed(8)) };
  });
}

export class Expenses {
  constructor({ state, ds, tg }) { Object.assign(this, { state, ds, tg }); }

  async sample(force = false) {
    const owner = this.state.get('owner');
    if (!Number.isSafeInteger(owner) || owner <= 0 || this.busy) return;
    const record = this.state.get(cell) ?? { history:[] };
    const now = this.state.clock();
    if (!force && !due(now, record.checked, interval)) return;
    this.busy = true;
    try {
      record.checked = now;
      this.state.set(cell, record);
      let data;
      try { data = await this.ds.balance(); } catch { return; }
      const values = balances(data);
      if (typeof data?.is_available !== 'boolean' || (data.is_available && !Object.keys(values).length)) return;
      const at = this.state.clock();
      record.history = record.history.filter(row => row.at >= at - hour && row.at <= at).slice(-60);
      record.history.push({ at, values });
      const alerts = [];
      if (!data.is_available && !record.insufficient && due(at, record.lowAlert, hour)) {
        alerts.push('DeepSeek сообщает, что средств на счёте недостаточно.');
        record.lowAlert = at;
      }
      record.insufficient = !data.is_available;
      const drops = changes(record.history).filter(row => row.drop >= thresholds[row.currency]);
      if (drops.length && due(at, record.dropAlert, hour)) {
        const amounts = drops.map(row => amount(row.drop, row.currency)).join(', ');
        alerts.push('Баланс общего счёта DeepSeek снизился на ' + amounts + ' от максимума за последний час.');
        record.dropAlert = at;
      }
      // Persist cooldowns before sending. Telegram may accept a message even
      // if the network fails before we receive its acknowledgment.
      this.state.set(cell, record);
      if (alerts.length && this.state.get('owner') === owner) await this.tg.send(owner, alerts.join('\n'));
    } finally { this.busy = false; }
  }

  summary() {
    const record = this.state.get(cell);
    const last = record?.history.at(-1);
    if (!last || this.state.clock() - last.at > 2 * interval) return 'DeepSeek · нет свежих данных о балансе.';
    const lines = ['DeepSeek · общий счёт'];
    if (record.insufficient) lines.push('Недостаточно средств.');
    for (const row of changes(record.history)) {
      lines.push('Баланс ' + amount(row.value, row.currency) +
        (row.drop >= 0.005 ? ' · снижение от максимума за час на ' + amount(row.drop, row.currency) : ''));
    }
    lines.push('На баланс влияют пополнения и все сервисы этого аккаунта.');
    return lines.join('\n');
  }
}
