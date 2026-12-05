-- Invoices: Admin → Invoices and the PDF invoice attached to booking emails.
-- Additive only: two new tables and one new foreign key. Existing tables and data are not changed.
-- Only needed for a database created BEFORE this version (a fresh `prisma migrate dev --name init` already includes it).

-- CreateTable
CREATE TABLE `Invoice` (
    `id` VARCHAR(191) NOT NULL,
    `number` VARCHAR(191) NOT NULL,
    `fy` VARCHAR(191) NOT NULL,
    `seq` INTEGER NOT NULL,
    `kind` VARCHAR(191) NOT NULL DEFAULT 'booking',
    `bookingId` VARCHAR(191) NULL,
    `issuedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `status` VARCHAR(191) NOT NULL DEFAULT 'PAID',
    `billTo` JSON NOT NULL,
    `seller` JSON NOT NULL,
    `lines` JSON NOT NULL,
    `total` INTEGER NOT NULL,
    `taxable` INTEGER NOT NULL,
    `cgst` INTEGER NOT NULL,
    `sgst` INTEGER NOT NULL,
    `gst` BOOLEAN NOT NULL DEFAULT true,
    `paymentRef` VARCHAR(191) NULL,
    `paidAt` DATETIME(3) NULL,
    `notes` TEXT NULL,
    `emailedTo` VARCHAR(191) NULL,
    `emailedAt` DATETIME(3) NULL,
    `createdBy` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Invoice_number_key`(`number`),
    INDEX `Invoice_bookingId_idx`(`bookingId`),
    INDEX `Invoice_issuedAt_idx`(`issuedAt`),
    UNIQUE INDEX `Invoice_fy_seq_key`(`fy`, `seq`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `InvoiceCounter` (
    `fy` VARCHAR(191) NOT NULL,
    `last` INTEGER NOT NULL DEFAULT 0,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`fy`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `Invoice` ADD CONSTRAINT `Invoice_bookingId_fkey` FOREIGN KEY (`bookingId`) REFERENCES `Booking`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
