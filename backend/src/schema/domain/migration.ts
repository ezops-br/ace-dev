/** One numbered SQL file. The checksum is made from the bytes of the file. */
export type Migration = { name: string; checksum: string; sql: string };

/** What the database keeps of a migration that ran. */
export type Applied = { name: string; checksum: string };

export class InvalidMigrations extends Error {}

const NAME = /^(\d{4})_[a-z0-9_]+\.sql$/;

/**
 * The migrations in the order they run: by number. A name is four digits, an underscore and
 * words, like "0003_card_numbers.sql". All packages share one row of numbers, so no number is
 * used twice.
 */
export function ordered(migrations: Migration[]): Migration[] {
  const numbers = new Map<string, string>();
  for (const { name } of migrations) {
    const number = NAME.exec(name)?.[1];
    if (!number) throw new InvalidMigrations(`"${name}" is not a migration name like 0003_card_numbers.sql.`);
    const other = numbers.get(number);
    if (other) throw new InvalidMigrations(`"${other}" and "${name}" have the same number.`);
    numbers.set(number, name);
  }
  return [...migrations].sort((a, b) => (a.name < b.name ? -1 : 1));
}

/**
 * What a database with these applied migrations still needs. `pending` are the ones that did not
 * run, in the order given. `changed` are the ones that ran from a file that is now different: an
 * applied file is never edited, so this is an error and nothing may run. A migration the database
 * has and this code does not know comes from newer code and is left alone.
 */
export function plan(migrations: Migration[], applied: Applied[]): { pending: Migration[]; changed: string[] } {
  const checksums = new Map(applied.map(({ name, checksum }) => [name, checksum]));
  return {
    pending: migrations.filter(({ name }) => !checksums.has(name)),
    changed: migrations
      .filter(({ name, checksum }) => checksums.has(name) && checksums.get(name) !== checksum)
      .map(({ name }) => name),
  };
}

/** The schema is the one this code expects: every migration ran, from the file as it is now. */
export function current(migrations: Migration[], applied: Applied[]): boolean {
  const { pending, changed } = plan(migrations, applied);
  return pending.length === 0 && changed.length === 0;
}
