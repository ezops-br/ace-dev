import type { ListedMember, Member } from "./api";

/** The two letters in an avatar. */
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase())
    .join("");

/**
 * How a member is named where a card is given to someone. An agent is marked in the text, with
 * whose it is. Until the list of members is in, the owner's name is not known.
 */
export function memberLabel(member: Member | ListedMember, myId: number | undefined) {
  if (member.kind === "human" || member.managed) return member.name;
  if (member.ownerId === myId) return `${member.name} (your agent)`;
  const owner = "ownerName" in member ? member.ownerName : null;
  return owner ? `${member.name} (agent of ${owner})` : `${member.name} (agent)`;
}
