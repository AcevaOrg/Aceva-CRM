/** Digits that look like a payment card number (13 to 19 digits, spaces or dashes allowed) are refused in references. */
export const looksLikeCardNumber = (s: string): boolean => {
  const digits = s.replace(/[\s-]/g, '');
  if (!/^\d{13,19}$/.test(digits)) return false;
  let total = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    total += d;
  }
  return total % 10 === 0;
};

/** True when any run of digits in the text is a valid card number. */
export const containsCardNumber = (s: string): boolean => (s.match(/\d[\d -]{11,24}\d/g) ?? []).some(looksLikeCardNumber);
