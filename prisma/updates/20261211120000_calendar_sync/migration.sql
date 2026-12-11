-- Calendar sync with Airbnb (and other sites) via iCal links.
-- Additive only: four new nullable columns on `Room` and one new table. Existing data is not changed.

-- AlterTable
ALTER TABLE `Room` ADD COLUMN `icalToken` VARCHAR(64) NULL,
    ADD COLUMN `icalImportUrl` VARCHAR(1000) NULL,
    ADD COLUMN `icalSyncedAt` DATETIME(3) NULL,
    ADD COLUMN `icalSyncError` VARCHAR(500) NULL;

-- CreateIndex
CREATE UNIQUE INDEX `Room_icalToken_key` ON `Room`(`icalToken`);

-- CreateTable
CREATE TABLE `ExternalBlock` (
    `id` VARCHAR(191) NOT NULL,
    `roomId` VARCHAR(191) NOT NULL,
    `date` DATE NOT NULL,
    `source` VARCHAR(40) NOT NULL DEFAULT 'airbnb',
    `summary` VARCHAR(200) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ExternalBlock_roomId_date_idx`(`roomId`, `date`),
    UNIQUE INDEX `ExternalBlock_roomId_date_source_key`(`roomId`, `date`, `source`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ExternalBlock` ADD CONSTRAINT `ExternalBlock_roomId_fkey` FOREIGN KEY (`roomId`) REFERENCES `Room`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
