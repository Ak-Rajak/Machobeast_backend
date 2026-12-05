import mongoose from 'mongoose';
import { connectDB, disconnectDB } from '../config/db.js';
import { Product } from '../models/product.model.js';
import { User } from '../models/user.model.js';
import { ENV } from '../config/env.js';
import { allProducts } from '../../../Machobeast_frontend/src/data/products.js';

const seedDatabase = async () => {
  console.log('\n======================================================');
  console.log('       MachoBeast Production Database Seeder          ');
  console.log('======================================================\n');

  try {
    await connectDB();

    // 1. Seed Default Admin Account only if missing (never override existing user roles)
    console.log('[1/2] Checking Default Admin Account...');
    const adminEmail = 'admin@machobeast.com';
    const existingAdmin = await User.findOne({ email: adminEmail });
    if (!existingAdmin) {
      await User.create({
        name: 'MachoBeast Official Admin',
        email: adminEmail,
        password: 'Admin@12345',
        role: 'admin',
        phone: '9876543210'
      });
      console.log(`[Success] Created Admin Account: ${adminEmail}`);
    } else {
      console.log(`[Info] Existing user roles preserved untouched.`);
    }

    // 2. Seed Full Master Catalog (50 Products including ON RCB Limited Edition)
    console.log(`\n[2/2] Seeding Full Master Catalog (${allProducts.length} Products) into MongoDB Atlas...`);
    let insertedCount = 0;
    let updatedCount = 0;

    for (const prod of allProducts) {
      const searchCriteria = prod.id
        ? { $or: [{ id: prod.id }, { name: prod.name }] }
        : { name: prod.name };

      const existing = await Product.findOne(searchCriteria);
      const effectivePrice = Number(prod.price || prod.variants?.[0]?.price || 999);
      const effectiveMrp = Number(prod.mrp || prod.variants?.[0]?.mrp || Math.round(effectivePrice * 1.35));

      const payload = {
        id: prod.id,
        name: prod.name,
        brand: prod.brand,
        category: prod.category,
        description: prod.description,
        image: prod.image,
        price: effectivePrice,
        mrp: effectiveMrp,
        rating: prod.rating || 4.8,
        numReviews: prod.numReviews || 120,
        isVeg: prod.isVeg !== false,
        isBestseller: !!prod.isBestseller,
        isActive: prod.isActive !== false,
        inStock: prod.inStock !== false,
        stockQuantity: prod.stockQuantity ?? 50,
        variants: prod.variants && prod.variants.length > 0 ? prod.variants : [
          {
            weight: 'Standard',
            flavor: 'Regular',
            price: effectivePrice,
            mrp: effectiveMrp,
            unitPrice: `₹${Math.round(effectivePrice / 10)} / 100 g`
          }
        ]
      };

      if (!existing) {
        await Product.create(payload);
        insertedCount++;
      } else {
        await Product.findByIdAndUpdate(existing._id, payload, { new: true });
        updatedCount++;
      }
    }

    const totalInDB = await Product.countDocuments();
    console.log(`\n[Summary] Products Inserted: ${insertedCount}`);
    console.log(`[Summary] Products Updated: ${updatedCount}`);
    console.log(`[Summary] Total Products in Database: ${totalInDB}`);

    // Verify Optimum Nutrition RCB product exists in DB
    const onRcb = await Product.findOne({
      $or: [
        { id: 'on-rcb-gold-standard-whey-2lb' },
        { name: /Optimum Nutrition.*RCB/i }
      ]
    });
    if (onRcb) {
      console.log(`[Verified] Optimum Nutrition RCB Whey Protein is active in DB (ID: ${onRcb.id || onRcb._id})`);
    } else {
      console.warn(`[Warning] Optimum Nutrition RCB Whey Protein was not found in DB!`);
    }

    console.log('\n------------------------------------------------------');
    console.log(' SUCCESS: Database seeding finished smoothly!');
    console.log('------------------------------------------------------\n');
  } catch (error) {
    console.error(`\n[Error] Database Seeding Failed: ${error.message}`);
  } finally {
    await disconnectDB();
    process.exit(0);
  }
};

seedDatabase();
