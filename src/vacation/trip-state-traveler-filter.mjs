const GENERIC_TRAVELER_WORDS = new Set([
  'a', 'an', 'the', 'my', 'our', 'your', 'their', 'this', 'that', 'these', 'those', 'of',
  'both', 'all', 'whole', 'entire', 'other', 'another', 'each', 'every', 'some', 'any',
  'one', 'ones', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'first', 'second', 'third', 'fourth', 'eldest', 'oldest', 'youngest',
  'older', 'younger', 'big', 'bigger', 'biggest', 'little', 'littler', 'littlest',
  'small', 'smaller', 'smallest', 'middle', 'baby', 'toddler', 'teen', 'teenage', 'teenager',
  'grown', 'young', 'senior', 'year', 'years', 'old', 'olds',
  'kid', 'kids', 'child', 'children', 'kiddo', 'kiddos', 'son', 'sons', 'daughter', 'daughters',
  'boy', 'boys', 'girl', 'girls', 'sibling', 'siblings', 'twin', 'twins',
  'parent', 'parents', 'mom', 'mother', 'dad', 'father', 'husband', 'wife', 'spouse', 'partner',
  'adult', 'adults', 'person', 'people', 'guest', 'guests', 'traveler', 'travelers', 'traveller', 'travellers',
  'family', 'families', 'household', 'group', 'party', 'crew', 'gang', 'team', 'member', 'members', 'folks',
  'everyone', 'everybody', 'anyone', 'anybody', 'someone', 'somebody', 'nobody',
  'us', 'we', 'me', 'myself', 'self', 'them', 'they', 'him', 'her', 'you',
  'grandma', 'grandmother', 'grandpa', 'grandfather', 'grandparent', 'grandparents',
  'sister', 'sisters', 'brother', 'brothers', 'aunt', 'uncle', 'cousin', 'cousins', 'friend', 'friends',
]);

export function isGenericTravelerDescriptor(rawName) {
  const cleaned = String(rawName || '').normalize('NFKC').trim().toLowerCase();
  if (!cleaned) return true;
  const tokens = cleaned.match(/[\p{L}\p{M}\p{N}]+/gu) || [];
  if (!tokens.length) return true;
  return tokens.every((token) => GENERIC_TRAVELER_WORDS.has(token) || /^\d+(?:yo|yr|yrs)?$/.test(token));
}
