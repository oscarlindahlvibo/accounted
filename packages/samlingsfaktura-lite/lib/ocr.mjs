/** Luhn (mod 10) check digit for a digit string, as used by Swedish OCR references. */
export function luhnDigit(payload) {
  let sum = 0
  for (let i = 0; i < payload.length; i++) {
    let d = Number(payload[payload.length - 1 - i])
    if (i % 2 === 0) { d *= 2; if (d > 9) d -= 9 }
    sum += d
  }
  return (10 - (sum % 10)) % 10
}

/** Is the digit string a valid mod 10 reference (last digit is the check digit)? */
export function luhnValid(ref) {
  return /^\d{2,}$/.test(ref) && luhnDigit(ref.slice(0, -1)) === Number(ref.slice(-1))
}

/**
 * OCR reference for a document sequence number: the number padded to 5 digits, then the
 * length digit (total length incl. length and check digit, mod 10), then the Luhn check digit.
 * The sequence number alone makes it unique per document.
 */
export function ocrFor(seq) {
  const base = String(seq).padStart(5, '0')
  const withLength = base + String((base.length + 2) % 10)
  return withLength + luhnDigit(withLength)
}
