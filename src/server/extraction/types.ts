/** A value read from the document. `value` is null when not found; we never invent values. */
export type Field<T> = { value: T | null; confidence: number; page?: number; line?: number; raw?: string };
export type ItemFields = {
  description: Field<string>;
  hsn: Field<string>;
  quantity: Field<string>; // decimal string, up to 3 dp
  unit: Field<string>;
  unitPricePaise: Field<number>;
  discountPaise: Field<number>;
  taxablePaise: Field<number>;
  taxRateBp: Field<number>;
  lineTotalPaise: Field<number>;
};
export type InvoiceFields = {
  sellerName: Field<string>;
  sellerGstin: Field<string>;
  buyerName: Field<string>;
  buyerGstin: Field<string>;
  invoiceNumber: Field<string>;
  invoiceDate: Field<string>; // YYYY-MM-DD
  dueDate: Field<string>;
  poReference: Field<string>;
  paymentTerms: Field<string>;
  items: ItemFields[];
  taxableValuePaise: Field<number>;
  cgstPaise: Field<number>;
  sgstPaise: Field<number>;
  igstPaise: Field<number>;
  otherChargesPaise: Field<number>;
  totalPaise: Field<number>;
};
export type Issue = {
  code: string;
  severity: "error" | "warning";
  field: string;
  message: string;
};
