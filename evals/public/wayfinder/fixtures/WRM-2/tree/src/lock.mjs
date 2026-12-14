/** Opens the door with the code `lockerCode` through the lock's local address. */
export async function openDoor(lockerCode, address) {
	const reply = await fetch(`http://${address}/open/${lockerCode}`, {
		method: "POST",
	});
	if (!reply.ok) throw new Error(`lock ${lockerCode} answered ${reply.status}`);
}
