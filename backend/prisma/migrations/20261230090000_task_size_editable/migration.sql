-- The author of an open task may now change its size. Points still never change on their own: only together with the size
-- (the service takes them from the size table as it is at that moment).
CREATE OR REPLACE FUNCTION "protect_task_record"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."number" IS DISTINCT FROM OLD."number"
     OR NEW."personal" IS DISTINCT FROM OLD."personal"
     OR NEW."original_deadline" IS DISTINCT FROM OLD."original_deadline"
     OR (NEW."points" IS DISTINCT FROM OLD."points" AND NEW."size" IS NOT DISTINCT FROM OLD."size")
     OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'A task keeps its number, kind and first deadline, and its points change only with its size'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;
