-- The agent a human chose for new cards in a workspace, or NULL. Holds the chosen membership
-- until a card using this default has been inserted. The same choice and lock as
-- default_card_agent (0046), without the fall back to the workspace's ACE.
CREATE FUNCTION chosen_card_agent(w integer, human integer) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE chosen integer;
BEGIN
  SELECT d.agent_id INTO chosen FROM default_agents d
    JOIN workspace_members m ON (m.workspace_id, m.user_id) = (d.workspace_id, d.agent_id)
    WHERE d.workspace_id = w AND d.human_id = human FOR KEY SHARE OF m;
  RETURN chosen;
END;
$$;
