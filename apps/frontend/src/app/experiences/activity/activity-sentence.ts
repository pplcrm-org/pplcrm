/** "Collected a donation of $5" reads on from the person's name: "Robin collected a donation of $5". */
export function continueSentence(activity: string): string {
  return activity.charAt(0).toLowerCase() + activity.slice(1);
}
