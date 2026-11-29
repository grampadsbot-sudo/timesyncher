import { sayVacationNotTrip } from './customer-visible-copy.mjs';
import { upgradeHouseholdPlanYearWording } from './household-plan-year-copy.mjs';
import { normalizeLodgingCheckoutWording } from './reply-lodging-checkout-wording.mjs';

export { HOUSEHOLD_PLAN_YEAR_LINE, HOUSEHOLD_PLAN_YEAR_PATTERN } from './household-plan-year-copy.mjs';

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DATE_THEN_VACATION = new RegExp(`\\b(${MONTH}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,\\s*\\d{4})?)\\s+vacation\\b`, 'gi');

export function finalizeCustomerReplyText(text) {
  const value = upgradeHouseholdPlanYearWording(String(text || '').trim()).replace(DATE_THEN_VACATION, '$1 stay');
  return normalizeLodgingCheckoutWording(value);
}

function plainCustomerText(value) {
  let text = String(value || '');
  let out = '';
  for (let i = 0; i < text.length;) {
    if (text.startsWith('**', i)) {
      const end = text.indexOf('**', i + 2);
      const newline = text.indexOf('\n', i + 2);
      if (end > i + 2 && (newline === -1 || end < newline)) {
        out += text.slice(i + 2, end);
        i = end + 2;
        continue;
      }
    }
    out += text[i];
    i += 1;
  }
  text = out;
  out = '';
  for (let i = 0; i < text.length;) {
    const prev = i === 0 ? '' : text[i - 1];
    const atEdge = i === 0 || prev === ' ' || prev === '\n' || prev === '\t' || prev === '(';
    if (atEdge && text[i] === '*' && text[i + 1] !== '*') {
      const end = text.indexOf('*', i + 1);
      const newline = text.indexOf('\n', i + 1);
      const after = end === -1 ? '' : text[end + 1] || '';
      const afterOk = after === '' || ' \n\t).,!?;:'.includes(after);
      if (end > i + 1 && (newline === -1 || end < newline) && afterOk) {
        out += text.slice(i + 1, end);
        i = end + 1;
        continue;
      }
    }
    out += text[i];
    i += 1;
  }
  return out;
}

export function finalizeTripStateReplyText(value) {
  return finalizeCustomerReplyText(sayVacationNotTrip(plainCustomerText(String(value || '').trim())));
}
