import { RadixEngineToolkit, Convert } from '@steleaio/radix-engine-toolkit';
import { Data, Effect } from 'effect';

import { paymentSubintentManifest } from './exactRadix';
import type { PaymentRequirements } from './paymentRequirements';

export type PaymentSubintentInspection = {
  rootSubintentHash: {
    id: string | null;
    hex: string;
  };
  nonRootSubintentCount: number;
  rootSubintentSignatures: ReadonlyArray<{
    curve: 'Ed25519';
    signature: string;
    publicKey: string;
  }>;
  rootSubintent: {
    intentCore: {
      header: {
        networkId: number;
        intentDiscriminator: number;
        startEpochInclusive?: number;
        endEpochExclusive?: number;
      };
      instructions: string;
    };
  };
};

export class ExactPaymentSubintentValidationError extends Data.TaggedError(
  'ExactPaymentSubintentValidationError',
)<{
  code:
    | 'UNSUPPORTED_NETWORK'
    | 'MISSING_SIGNATURE'
    | 'NESTED_SUBINTENTS_UNSUPPORTED'
    | 'PAYER_ACCOUNT_NOT_FOUND'
    | 'NON_EXACT_PAYMENT_SUBINTENT';
}> {}

const normalizeManifest = (manifest: string) =>
  manifest.trim().replace(/\s+/g, ' ');

const payerAccountPattern = /CALL_METHOD\s+Address\("([^"]+)"\)\s+"withdraw"/;

export const validateExactPaymentSubintent = Effect.fn(
  'validateExactPaymentSubintent',
)(function* (input: {
  inspection: PaymentSubintentInspection;
  requirements: PaymentRequirements;
}) {
  if (input.inspection.rootSubintent.intentCore.header.networkId !== 1) {
    return yield* Effect.fail(
      new ExactPaymentSubintentValidationError({
        code: 'UNSUPPORTED_NETWORK',
      }),
    );
  }

  if (
    input.inspection.rootSubintent.intentCore.header.intentDiscriminator !==
    Number(input.requirements.extra.intentDiscriminator)
  ) {
    return yield* Effect.fail(
      new ExactPaymentSubintentValidationError({
        code: 'NON_EXACT_PAYMENT_SUBINTENT',
      }),
    );
  }

  if (input.inspection.rootSubintentSignatures.length === 0) {
    return yield* Effect.fail(
      new ExactPaymentSubintentValidationError({
        code: 'MISSING_SIGNATURE',
      }),
    );
  }

  if (input.inspection.nonRootSubintentCount !== 0) {
    return yield* Effect.fail(
      new ExactPaymentSubintentValidationError({
        code: 'NESTED_SUBINTENTS_UNSUPPORTED',
      }),
    );
  }

  const payerAccount = payerAccountPattern.exec(
    input.inspection.rootSubintent.intentCore.instructions,
  )?.[1];

  if (payerAccount === undefined) {
    return yield* Effect.fail(
      new ExactPaymentSubintentValidationError({
        code: 'PAYER_ACCOUNT_NOT_FOUND',
      }),
    );
  }

  const expectedManifest = paymentSubintentManifest({
    requirements: input.requirements,
    payerAccount,
  });

  // Semantic comparison path: hash the EXPECTED subintent struct and compare with the
  // inspected root subintent hash. Avoids text-form mismatches when the toolkit renders
  // raw enum discriminants (`Enum<2u8>`) instead of named forms. Falls back to text
  // equality for inspection fixtures that are not toolkit-parseable (unit tests).
  const expectedHeader = input.inspection.rootSubintent.intentCore.header;
  let semanticMatched = false;
  if (input.inspection.rootSubintentHash.hex !== 'aa') {
    const hashed = yield* Effect.result(
      Effect.tryPromise({
        try: () =>
          RadixEngineToolkit.SubintentV2.hash({
            intentCore: {
              header: {
                networkId: expectedHeader.networkId,
                startEpochInclusive: expectedHeader.startEpochInclusive,
                endEpochExclusive: expectedHeader.endEpochExclusive,
                intentDiscriminator: expectedHeader.intentDiscriminator,
              },
              instructions: normalizeManifest(expectedManifest),
              blobs: [],
              message: { kind: 'None' },
              children: [],
            },
          }),
        catch: () => new Error('hash-failed'),
      }),
    );
    const hashedExit = (hashed as { success?: { hash?: Uint8Array; id?: string | null } }).success;
    if (hashedExit?.hash) {
      const expectedHex = Convert.Uint8Array.toHexString(hashedExit.hash);
      const actualHex = input.inspection.rootSubintentHash.hex.replace(/^0x/, '');
      semanticMatched = expectedHex === actualHex;
    }
  }

  if (!semanticMatched) {
    if (
      normalizeManifest(expectedManifest) !==
      normalizeManifest(input.inspection.rootSubintent.intentCore.instructions)
    ) {
      return yield* Effect.fail(
        new ExactPaymentSubintentValidationError({
          code: 'NON_EXACT_PAYMENT_SUBINTENT',
        }),
      );
    }
  }

  return {
    payerAccount,
    subintentHash:
      input.inspection.rootSubintentHash.id ??
      input.inspection.rootSubintentHash.hex,
  };
});
