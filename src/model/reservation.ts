export interface ReservationInterface {
    requestId: string;
    tenant: string;
    account: string;
    amount: number;
    state: string;
    // Null until the reservation is settled, and for reservations settled before usage was recorded
    actualUsage: number | null;
}
