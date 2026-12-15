import { create } from 'zustand';

type FormStore = {
    fleetCardNumber: string;
    setFleetCardNumber: (name: string) => void;

    noFleetCard: boolean;
    setNoFleetCard: (value: boolean) => void;

    poNumber: string;
    setPoNumber: (name: string) => void;

    customerName: string;
    setCustomerName: (name: string) => void;

    // Whether the current customerName came from an actual selection (dropdown
    // pick, quick-select tap, or a verified fleet-card lookup) rather than being
    // hand-typed — any edit to the text box flips this back to false. Gates
    // submission so a free-typed name can never be submitted as a real AR customer.
    customerNameSelected: boolean;
    setCustomerNameSelected: (value: boolean) => void;

    driverName: string;
    setDriverName: (name: string) => void;

    vehicleInfo: string;
    setVehicleInfo: (name: string) => void;

    licensePlate: string;
    setLicensePlate: (lp: string) => void;

    quantity: number;
    setQuantity: (quantity: number) => void;

    amount: number;
    setAmount: (amount: number) => void;

    fuelType: string;
    setFuelType: (fuelType: string) => void;

    purchaseType: 'fuel' | 'non-fuel';
    setPurchaseType: (t: 'fuel' | 'non-fuel') => void;

    itemsDescription: string;
    setItemsDescription: (s: string) => void;

    // Which register/till the PO was rung through — only used at sites with
    // 2+ registers configured. Deliberately no default value (unlike
    // purchaseType/noFleetCard): the cashier must actively pick one.
    register: string;
    setRegister: (register: string) => void;

    resetForm: () => void;

    receipt: string | null;
    setReceipt: (receipt: string) => void;

    signature: string | null;
    setSignature: (signature: string) => void;

    // Payable form individual variables
    payableVendorName: string;
    setPayableVendorName: (vendorName: string) => void;
    payableCashAccount: { id: string; name: string; site: string } | null;
    setPayableCashAccount: (account: { id: string; name: string; site: string } | null) => void;

    payableLocation: string;
    setPayableLocation: (location: string) => void;

    payableNotes: string;
    setPayableNotes: (notes: string) => void;

    payablePaymentMethod: string;
    setPayablePaymentMethod: (paymentMethod: string) => void;

    payableAmount: number;
    setPayableAmount: (amount: number) => void;

    payableImages: string[];
    setPayableImages: (images: string[]) => void;

    date: Date | undefined;
    setDate: (date: Date | undefined) => void;

    stationName: string;
    setStationName: (stationName: string) => void;


    resetPayableForm: () => void;

    // ...existing props
    lotteryValues: {
        onlineSales: number;
        scratchSales: number;
        scratchFreeTickets: number;
        oldScratchTickets: number;
        onlineCancellations: number;
        onlineDiscounts: number;
        payouts: number;
        datawaveValue: number;
        datawaveFee: number;
        onDemandFreeTickets: number;
        onDemandCashPayout: number;
        scratchCashPayout: number;
        vouchersRedeemed: number;
    };
    setLotteryValues: (vals: Partial<{
        onlineSales: number;
        scratchSales: number;
        scratchFreeTickets: number;
        oldScratchTickets: number;
        onlineCancellations: number;
        onlineDiscounts: number;
        payouts: number;
        datawaveValue: number;
        datawaveFee: number;
        onDemandFreeTickets: number;
        onDemandCashPayout: number;
        scratchCashPayout: number;
        vouchersRedeemed: number;
    }>) => void;

    lotteryImages: string[];
    setLotteryImages: (images: string[]) => void;

    datawaveImages: string[],
    setDatawaveImages: (imgs: string[]) => void,

    lotterySite: string;
    setLotterySite: (site: string) => void;

    resetLotteryForm: () => void;
}

export const useFormStore = create<FormStore>((set) => ({
    fleetCardNumber: '',
    setFleetCardNumber: (fleetCardNumber) => set({ fleetCardNumber }),
    // Defaults to "no fleet card" — most PO customers don't carry one, and the
    // Upload Receipt button on fleet-card-only sites is gated on this being
    // true or on a verified card, so defaulting false would block a normal
    // transaction until the cashier proactively flipped the switch.
    noFleetCard: true,
    setNoFleetCard: (noFleetCard) => set({ noFleetCard }),
    poNumber: '',
    setPoNumber: (poNumber) => set({ poNumber }),
    stationName: '',
    setStationName: (stationName) => set({ stationName }),
    customerName: '',
    setCustomerName: (customerName) => set({ customerName }),
    customerNameSelected: false,
    setCustomerNameSelected: (customerNameSelected) => set({ customerNameSelected }),
    driverName: '',
    setDriverName: (driverName) => set({ driverName }),
    vehicleInfo: '',
    setVehicleInfo: (vehicleInfo) => set({ vehicleInfo }),
    licensePlate: '',
    setLicensePlate: (licensePlate) => set({ licensePlate }),
    quantity: 0,
    setQuantity: (quantity) => set({ quantity }),
    amount: 0,
    setAmount: (amount) => set({ amount }),
    fuelType: '',
    setFuelType: (fuelType) => set({ fuelType }),
    purchaseType: 'fuel',
    setPurchaseType: (purchaseType) => set({ purchaseType }),
    itemsDescription: '',
    setItemsDescription: (itemsDescription) => set({ itemsDescription }),
    register: '',
    setRegister: (register) => set({ register }),
    receipt: null,
    setReceipt: (receipt) => set({ receipt }),
    signature: null,
    setSignature: (signature) => set({ signature }),
    resetForm: () => set({
        fleetCardNumber: '',
        noFleetCard: true,
        poNumber: '',
        stationName: '',
        customerName: '',
        customerNameSelected: false,
        driverName: '',
        vehicleInfo: '',
        licensePlate: '',
        quantity: 0,
        amount: 0,
        fuelType: '',
        purchaseType: 'fuel',
        itemsDescription: '',
        register: '',
        receipt: null,
        signature: null,
    }),

    // Payable form implementation with individual variables
    payableVendorName: '',
    setPayableVendorName: (payableVendorName) => set({ payableVendorName }),
    payableCashAccount: null,
    setPayableCashAccount: (payableCashAccount) => set({ payableCashAccount }),

    date: new Date(),
    setDate: ((date) => set({ date })),

    payableLocation: '',
    setPayableLocation: (payableLocation) => set({ payableLocation }),

    payableNotes: '',
    setPayableNotes: (payableNotes) => set({ payableNotes }),

    payablePaymentMethod: '',
    setPayablePaymentMethod: (payablePaymentMethod) => set({ payablePaymentMethod }),

    payableAmount: 0,
    setPayableAmount: (payableAmount) => set({ payableAmount }),

    payableImages: [],
    setPayableImages: (payableImages) => set({ payableImages }),

    resetPayableForm: () => set({
        payableVendorName: '',
        payableCashAccount: null,
        payableLocation: '',
        payableNotes: '',
        payablePaymentMethod: '',
        payableAmount: 0,
        payableImages: [],
    }),

    lotteryValues: {
        onlineSales: 0,
        scratchSales: 0,
        scratchFreeTickets: 0,
        oldScratchTickets: 0,
        onlineCancellations: 0,
        onlineDiscounts: 0,
        payouts: 0,
        datawaveValue: 0,
        datawaveFee: 0,
        onDemandFreeTickets: 0,
        onDemandCashPayout: 0,
        scratchCashPayout: 0,
        vouchersRedeemed: 0,
    },
    setLotteryValues: (vals) =>
        set((state) => ({ lotteryValues: { ...state.lotteryValues, ...vals } })),

    lotteryImages: [],
    setLotteryImages: (lotteryImages) => set({ lotteryImages }),

    datawaveImages: [],
    setDatawaveImages: (datawaveImages) => set({ datawaveImages }),

    resetLotteryForm: () => set({
        lotteryValues: {
            onlineSales: 0,
            scratchSales: 0,
            scratchFreeTickets: 0,
            oldScratchTickets: 0,
            onlineCancellations: 0,
            onlineDiscounts: 0,
            payouts: 0,
            datawaveValue: 0,
            datawaveFee: 0,
            onDemandFreeTickets: 0,
            onDemandCashPayout: 0,
            scratchCashPayout: 0,
            vouchersRedeemed: 0,
        },
        lotteryImages: [],
        datawaveImages: [],
    }),
    // current selected site for lottery flow
    lotterySite: '',
    setLotterySite: (lotterySite: string) => set({ lotterySite }),
}));
