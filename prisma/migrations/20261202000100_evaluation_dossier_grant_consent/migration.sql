BEGIN;

ALTER TABLE icc."TerraqoAccessGrant" ADD COLUMN "evaluationDossierId" TEXT;
ALTER TABLE icc."TerraqoAccessGrant" ADD CONSTRAINT "TerraqoAccessGrant_evaluationDossierId_fkey"
  FOREIGN KEY ("evaluationDossierId") REFERENCES icc."TerraqoEvaluationDossier"(id)
  ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Legacy grants remain read/download only: no historical consent is inferred.
ALTER TABLE icc."TerraqoAccessGrant" ADD CONSTRAINT "evaluation_grant_explicit_consent" CHECK (
  ("evaluationDossierId" IS NOT NULL) = ('USE_IN_EVALUATION_DOSSIER' = ANY(scopes))
  AND ("evaluationDossierId" IS NULL OR
    (length("evaluationDossierId") > 0 AND "inviteEmail" IS NOT NULL AND "subjectUserId" IS NULL
      AND 'VIEW_COLLECTION' = ANY(scopes)))
);

CREATE FUNCTION icc.evaluation_grant_target_immutable() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, icc AS $$
BEGIN
  IF OLD."evaluationDossierId" IS DISTINCT FROM NEW."evaluationDossierId"
    OR (OLD."evaluationDossierId" IS NOT NULL AND
      (OLD."collectionId" IS DISTINCT FROM NEW."collectionId"
       OR OLD."inviteEmail" IS DISTINCT FROM NEW."inviteEmail"
       OR OLD."subjectUserId" IS DISTINCT FROM NEW."subjectUserId"
       OR OLD.scopes IS DISTINCT FROM NEW.scopes
       OR OLD."expiresAt" IS DISTINCT FROM NEW."expiresAt")) THEN
    RAISE EXCEPTION 'Evaluation grant consent is immutable; issue a new grant' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER evaluation_grant_target_immutable BEFORE UPDATE ON icc."TerraqoAccessGrant"
FOR EACH ROW EXECUTE FUNCTION icc.evaluation_grant_target_immutable();

CREATE FUNCTION icc.evaluation_review_target_immutable() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, icc AS $$
BEGIN
  IF OLD.snapshot #>> '{inviteTarget,evaluationDossierId}' IS DISTINCT FROM NEW.snapshot #>> '{inviteTarget,evaluationDossierId}'
    OR (OLD.snapshot #>> '{inviteTarget,evaluationDossierId}' IS NOT NULL AND
      (OLD.snapshot IS DISTINCT FROM NEW.snapshot OR OLD."scopeHash" IS DISTINCT FROM NEW."scopeHash"
       OR OLD."collectionId" IS DISTINCT FROM NEW."collectionId" OR OLD."workspaceId" IS DISTINCT FROM NEW."workspaceId"
       OR OLD."collectionVersion" IS DISTINCT FROM NEW."collectionVersion")) THEN
    RAISE EXCEPTION 'Evaluation review consent target is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER evaluation_review_target_immutable BEFORE UPDATE ON icc."TerraqoPublicationReview"
FOR EACH ROW EXECUTE FUNCTION icc.evaluation_review_target_immutable();

COMMIT;
