// Tokens and estimated cost of cloud replies, summed up per day and model.
const KEEP_DAYS = 400;
const pad = value => String(value).padStart(2, '0');
const dayOf = date => date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
const tokens = value => Number.isFinite(value) && value > 0 ? Math.round(value) : 0;

// `price` holds USD per million tokens: input, output, cached input.
export function costOf({ input, output, cached }, price) {
  if (!price) return null;
  const again = Math.min(tokens(cached), tokens(input));
  return ((tokens(input) - again) * price[0] + again * (price[2] ?? price[0]) + tokens(output) * price[1]) / 1e6;
}

export class ModelUsage {
  constructor({ db, now = () => new Date() }) { Object.assign(this, { db: db.db, now }); }

  record({ model, provider, price, plan }, usage) {
    if (!usage || typeof usage !== 'object') return;
    // A subscription or an installed program is not billed per token.
    const cost = plan ? 0 : Number.isFinite(usage.cost) && usage.cost >= 0 ? usage.cost : costOf(usage, price);
    const today = this.now();
    this.db.prepare(`INSERT INTO model_usage(day,model,provider,requests,input,output,cost) VALUES (?,?,?,1,?,?,?)
      ON CONFLICT(day,model,provider) DO UPDATE SET requests=requests+1, input=input+excluded.input, output=output+excluded.output,
      cost=CASE WHEN cost IS NULL AND excluded.cost IS NULL THEN NULL ELSE COALESCE(cost,0)+COALESCE(excluded.cost,0) END`)
      .run(dayOf(today), String(model).slice(0, 200), String(provider).slice(0, 80), tokens(usage.input), tokens(usage.output), cost);
    if (this.cleaned !== dayOf(today)) {
      this.cleaned = dayOf(today);
      this.db.prepare('DELETE FROM model_usage WHERE day<?').run(dayOf(new Date(today.getFullYear(), today.getMonth(), today.getDate() - KEEP_DAYS)));
    }
  }

  // The last `days` days including today.
  list(days = 30) {
    const span = Math.min(KEEP_DAYS, Math.max(1, Math.floor(Number(days)) || 30)), today = this.now();
    return this.db.prepare('SELECT day,model,provider,requests,input,output,cost FROM model_usage WHERE day>=? ORDER BY day DESC, requests DESC')
      .all(dayOf(new Date(today.getFullYear(), today.getMonth(), today.getDate() - span + 1))).map(row => ({ ...row }));
  }
}
