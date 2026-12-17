/**
 * Fix: Trigger de presencia - elimina referencia a updated_at inexistente
 */
export const up = (pgm) => {
  pgm.sql(`
    DROP TRIGGER IF EXISTS trigger_update_last_seen ON users;
    CREATE OR REPLACE FUNCTION update_last_seen_on_transition()
    RETURNS TRIGGER AS $$
    BEGIN
      IF NEW.is_online != OLD.is_online THEN
        NEW.last_seen = NOW();
      ELSE
        NEW.last_seen = OLD.last_seen;
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER trigger_update_last_seen
    BEFORE UPDATE ON users
    FOR EACH ROW
    EXECUTE FUNCTION update_last_seen_on_transition();
  `);
};

export const down = (pgm) => {
  pgm.sql(`DROP TRIGGER IF EXISTS trigger_update_last_seen ON users;`);
  pgm.dropFunction('update_last_seen_on_transition', [], { ifExists: true });
};