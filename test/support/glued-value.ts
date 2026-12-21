const WORDS = ['amber', 'basil', 'cedar', 'dune', 'ember', 'fjord', 'grove', 'harbor', 'iris', 'juniper'];

let issued = 0;

/** A static placeholder for a write-only value in tests, distinct on every call and not random. */
export function gluedValue(): string {
  issued += 1;
  return `dummy-${WORDS[issued % WORDS.length]}-${issued}-placeholder`;
}
