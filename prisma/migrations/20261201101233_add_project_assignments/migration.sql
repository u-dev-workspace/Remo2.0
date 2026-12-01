-- AlterTable
ALTER TABLE `Project` MODIFY `status` ENUM('DRAFT', 'OPEN', 'IN_TALK', 'IN_PROGRESS', 'CLOSED', 'ARCHIVED') NOT NULL DEFAULT 'OPEN';

-- AlterTable
ALTER TABLE `ProjectStatusHistory` MODIFY `from` ENUM('DRAFT', 'OPEN', 'IN_TALK', 'IN_PROGRESS', 'CLOSED', 'ARCHIVED') NULL,
    MODIFY `to` ENUM('DRAFT', 'OPEN', 'IN_TALK', 'IN_PROGRESS', 'CLOSED', 'ARCHIVED') NOT NULL;

-- CreateTable
CREATE TABLE `ProjectAssignment` (
    `id` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `projectId` VARCHAR(191) NOT NULL,
    `contractorId` VARCHAR(191) NOT NULL,
    `conversationId` VARCHAR(191) NULL,
    `status` ENUM('PENDING', 'ACCEPTED', 'DECLINED', 'CANCELLED', 'RELEASED', 'COMPLETED') NOT NULL DEFAULT 'PENDING',
    `activeFor` VARCHAR(191) NULL,
    `proposedById` VARCHAR(191) NULL,
    `notificationId` VARCHAR(191) NULL,
    `decidedAt` DATETIME(3) NULL,
    `releasedAt` DATETIME(3) NULL,

    UNIQUE INDEX `ProjectAssignment_activeFor_key`(`activeFor`),
    INDEX `ProjectAssignment_projectId_status_idx`(`projectId`, `status`),
    INDEX `ProjectAssignment_contractorId_status_idx`(`contractorId`, `status`),
    INDEX `ProjectAssignment_conversationId_idx`(`conversationId`),
    INDEX `ProjectAssignment_proposedById_idx`(`proposedById`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ProjectAssignment` ADD CONSTRAINT `ProjectAssignment_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `Project`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ProjectAssignment` ADD CONSTRAINT `ProjectAssignment_contractorId_fkey` FOREIGN KEY (`contractorId`) REFERENCES `Contractor`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ProjectAssignment` ADD CONSTRAINT `ProjectAssignment_conversationId_fkey` FOREIGN KEY (`conversationId`) REFERENCES `Conversation`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ProjectAssignment` ADD CONSTRAINT `ProjectAssignment_proposedById_fkey` FOREIGN KEY (`proposedById`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
