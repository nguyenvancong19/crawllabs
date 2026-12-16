-- `limits.active_hours: null` (a JSON null, as the API stores "no window") means "always active";
-- 0001 only handled a missing key, so profiles without a window were never leasable.
SET search_path = sourcing, public;

CREATE OR REPLACE FUNCTION in_active_hours(p_limits jsonb, p_ts timestamptz) RETURNS boolean
LANGUAGE plpgsql STABLE AS $$
DECLARE
    ah jsonb := p_limits -> 'active_hours';
    t  time;
    s  time;
    e  time;
BEGIN
    IF ah IS NULL OR jsonb_typeof(ah) <> 'object' THEN
        RETURN true;
    END IF;
    t := (p_ts AT TIME ZONE COALESCE(ah ->> 'tz', 'Asia/Shanghai'))::time;
    s := (ah ->> 'start')::time;
    e := (ah ->> 'end')::time;
    IF s IS NULL OR e IS NULL THEN
        RETURN true;
    END IF;
    IF s <= e THEN
        RETURN t >= s AND t < e;
    END IF;
    RETURN t >= s OR t < e;
END $$;
