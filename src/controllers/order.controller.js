import mongoose from 'mongoose';
import Razorpay from 'razorpay';
import crypto from 'crypto';
import { Order } from '../models/order.model.js';
import { Cart } from '../models/cart.model.js';
import { Product } from '../models/product.model.js';
import { ENV } from '../config/env.js';

// Helper to sanitize and link order items to products safely without BSON casting errors
const formatOrderItems = async (items = []) => {
  const formatted = [];
  for (const item of items) {
    const rawId = item.id || item._id || item.productId || '';
    const isMongoId = mongoose.Types.ObjectId.isValid(rawId) && /^[0-9a-fA-F]{24}$/.test(String(rawId));
    let productRef = isMongoId ? rawId : null;

    // If ID is a string slug (e.g. 'dn-l-carnitine'), check if product exists in MongoDB by name or slug
    if (!productRef && rawId) {
      try {
        const found = await Product.findOne({
          $or: [
            { name: item.name },
            { id: rawId }
          ]
        }).select('_id');
        if (found) {
          productRef = found._id;
        }
      } catch (err) {
        // Fallback gracefully
      }
    }

    formatted.push({
      product: productRef || null,
      productId: String(rawId),
      name: item.name || 'MachoBeast Product',
      image: item.image || '',
      price: Number(item.price) || 0,
      quantity: Math.max(1, Number(item.quantity) || 1),
      variant: item.variant || ''
    });
  }
  return formatted;
};

// Lazy-initialized Razorpay instance
const getRazorpayInstance = () => {
  if (!ENV.RAZORPAY_KEY_ID || !ENV.RAZORPAY_KEY_SECRET) {
    throw new Error('Razorpay API keys are not configured in environment variables.');
  }
  return new Razorpay({
    key_id: ENV.RAZORPAY_KEY_ID,
    key_secret: ENV.RAZORPAY_KEY_SECRET
  });
};

// @desc    Create Razorpay Order for client checkout
// @route   POST /api/v1/orders/razorpay-order
// @access  Public / Authenticated
export const createRazorpayOrder = async (req, res, next) => {
  try {
    const { amount } = req.body;

    if (!amount || amount <= 0) {
      return res.status(400).json({
        success: false,
        message: 'A valid order amount is required'
      });
    }

    const razorpay = getRazorpayInstance();

    // Razorpay requires amount in paise (1 INR = 100 paise)
    const options = {
      amount: Math.round(Number(amount) * 100),
      currency: 'INR',
      receipt: `receipt_mb_${Date.now()}`
    };

    const razorpayOrder = await razorpay.orders.create(options);

    res.status(200).json({
      success: true,
      data: {
        order: razorpayOrder,
        keyId: ENV.RAZORPAY_KEY_ID
      }
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Verify Razorpay payment signature & persist order in MongoDB
// @route   POST /api/v1/orders/verify-payment
// @access  Public / Authenticated
export const verifyRazorpayPayment = async (req, res, next) => {
  try {
    const {
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature,
      items,
      shippingAddress,
      totalAmount,
      guestEmail
    } = req.body;

    if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
      return res.status(400).json({
        success: false,
        message: 'Missing Razorpay verification parameters'
      });
    }

    // Generate expected HMAC SHA256 signature
    const body = `${razorpayOrderId}|${razorpayPaymentId}`;
    const expectedSignature = crypto
      .createHmac('sha256', ENV.RAZORPAY_KEY_SECRET)
      .update(body.toString())
      .digest('hex');

    const isAuthentic = expectedSignature === razorpaySignature;

    if (!isAuthentic) {
      return res.status(400).json({
        success: false,
        message: 'Payment verification failed: Invalid transaction signature'
      });
    }

    // Unique MachoBeast Order ID
    const customOrderId = `MB-${new Date().getFullYear()}-${Math.floor(10000 + Math.random() * 90000)}`;

    // Persist verified order into MongoDB Atlas
    const orderItems = await formatOrderItems(items);

    const order = await Order.create({
      orderId: customOrderId,
      user: req.user?._id || null,
      guestEmail: guestEmail || (req.user ? req.user.email : 'guest@machobeast.com'),
      orderItems,
      shippingAddress,
      paymentMethod: req.body.paymentMethod || 'Razorpay',
      paymentResult: {
        razorpayOrderId,
        razorpayPaymentId,
        razorpaySignature,
        status: 'Captured',
        paidAt: new Date()
      },
      totalAmount: Number(totalAmount) || 0,
      itemsPrice: Number(totalAmount) || 0,
      shippingPrice: 0,
      isPaid: true,
      paidAt: new Date(),
      orderStatus: 'Confirmed'
    });

    // If user is authenticated, clear their persistent cart in MongoDB
    if (req.user?._id) {
      await Cart.findOneAndUpdate({ user: req.user._id }, { items: [] });
    }

    res.status(201).json({
      success: true,
      message: 'Payment verified and Order placed successfully!',
      data: order
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Create Cash on Delivery (COD) Order
// @route   POST /api/v1/orders/cod
// @access  Public / Authenticated
export const createCodOrder = async (req, res, next) => {
  try {
    const { items, shippingAddress, totalAmount, guestEmail } = req.body;

    const customOrderId = `MB-${new Date().getFullYear()}-${Math.floor(10000 + Math.random() * 90000)}`;

    const orderItems = await formatOrderItems(items);

    const order = await Order.create({
      orderId: customOrderId,
      user: req.user?._id || null,
      guestEmail: guestEmail || (req.user ? req.user.email : 'guest@machobeast.com'),
      orderItems,
      shippingAddress,
      paymentMethod: 'COD',
      paymentResult: {
        status: 'Pending'
      },
      totalAmount: Number(totalAmount) || 0,
      itemsPrice: Number(totalAmount) || 0,
      shippingPrice: 0,
      isPaid: false,
      orderStatus: 'Confirmed'
    });

    // If user is authenticated, clear their persistent cart in MongoDB
    if (req.user?._id) {
      await Cart.findOneAndUpdate({ user: req.user._id }, { items: [] });
    }

    res.status(201).json({
      success: true,
      message: 'COD Order placed successfully!',
      data: order
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get logged in user's personal orders
// @route   GET /api/v1/orders/my-orders
// @access  Protected
export const getMyOrders = async (req, res, next) => {
  try {
    const orders = await Order.find({
      $or: [
        { user: req.user._id },
        ...(req.user.email ? [{ guestEmail: req.user.email.toLowerCase() }] : [])
      ]
    }).sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      count: orders.length,
      data: orders
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Track an order publicly by Order ID (e.g. MB-2026-62589) or AWB trackingNumber
// @route   GET /api/v1/orders/track/:orderId
// @access  Public
export const trackOrder = async (req, res, next) => {
  try {
    const rawQuery = decodeURIComponent(String(req.params.orderId || ''))
      .trim()
      .replace(/^#/, '');

    if (!rawQuery) {
      return res.status(400).json({ success: false, message: 'Please provide an Order ID or Tracking AWB number.' });
    }

    const escaped = rawQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`^${escaped}$`, 'i');

    const order = await Order.findOne({
      $or: [
        { orderId: regex },
        { trackingNumber: regex }
      ]
    });

    if (!order) {
      return res.status(404).json({
        success: false,
        message: `No order found matching "${rawQuery}". Check your Order ID (e.g. MB-2026-XXXXX) or AWB number.`
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        _id: order._id,
        orderId: order.orderId,
        createdAt: order.createdAt,
        orderStatus: order.orderStatus || 'Confirmed',
        courierPartner: order.courierPartner || 'Blue Dart Express',
        trackingNumber: order.trackingNumber || '',
        shippedAt: order.shippedAt,
        deliveredAt: order.deliveredAt,
        totalAmount: order.totalAmount,
        paymentMethod: order.paymentMethod,
        isPaid: order.isPaid,
        shippingAddress: {
          fullName: order.shippingAddress?.fullName || '',
          city: order.shippingAddress?.city || '',
          state: order.shippingAddress?.state || '',
          pincode: order.shippingAddress?.pincode || ''
        },
        orderItems: order.orderItems || []
      }
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Cancel customer's own order (Confirmed / Processing only)
// @route   PATCH /api/v1/orders/:id/cancel
// @access  Protected
export const cancelMyOrder = async (req, res, next) => {
  try {
    const rawId = req.params.id;
    const isMongoId = mongoose.Types.ObjectId.isValid(rawId) && /^[0-9a-fA-F]{24}$/.test(String(rawId));
    const order = isMongoId
      ? await Order.findById(rawId)
      : await Order.findOne({ orderId: rawId });

    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    const ownsById = order.user && String(order.user) === String(req.user._id);
    const ownsByEmail = order.guestEmail && req.user.email && order.guestEmail.toLowerCase() === req.user.email.toLowerCase();
    const isAdminUser = req.user.role === 'admin';

    if (!ownsById && !ownsByEmail && !isAdminUser) {
      return res.status(403).json({ success: false, message: 'You are not authorized to cancel this order' });
    }

    if (order.orderStatus === 'Shipped' || order.orderStatus === 'Delivered') {
      return res.status(400).json({
        success: false,
        message: `Cannot cancel order because it is already ${order.orderStatus}.`
      });
    }

    if (order.orderStatus === 'Cancelled') {
      return res.status(200).json({ success: true, data: order, message: 'Order is already cancelled' });
    }

    order.orderStatus = 'Cancelled';
    await order.save();

    return res.status(200).json({
      success: true,
      data: order,
      message: `Order ${order.orderId} cancelled successfully`
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get all orders (Admin or current user)
// @route   GET /api/v1/orders
// @access  Public / Authenticated
export const getAllOrders = async (req, res, next) => {
  try {
    const orders = await Order.find().sort({ createdAt: -1 });
    res.status(200).json({
      success: true,
      count: orders.length,
      data: orders
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get admin dashboard analytics & stats
// @route   GET /api/v1/orders/admin/stats
// @access  Admin
export const getAdminDashboardStats = async (req, res, next) => {
  try {
    const now = new Date();
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const startOfThisMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const startOfLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const endOfLastMonth = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59);

    // 1. Overall revenue & order stats
    const overallStats = await Order.aggregate([
      {
        $group: {
          _id: null,
          totalRevenue: { $sum: { $cond: [{ $ne: ['$orderStatus', 'Cancelled'] }, '$totalAmount', 0] } },
          totalOrders: { $sum: 1 },
          deliveredOrders: { $sum: { $cond: [{ $eq: ['$orderStatus', 'Delivered'] }, 1, 0] } },
          pendingOrders: { $sum: { $cond: [{ $in: ['$orderStatus', ['Confirmed', 'Processing']] }, 1, 0] } },
          shippedOrders: { $sum: { $cond: [{ $eq: ['$orderStatus', 'Shipped'] }, 1, 0] } },
          cancelledOrders: { $sum: { $cond: [{ $eq: ['$orderStatus', 'Cancelled'] }, 1, 0] } }
        }
      }
    ]);

    // 2. This month vs last month revenue
    const thisMonthRevenue = await Order.aggregate([
      { $match: { createdAt: { $gte: startOfThisMonth }, orderStatus: { $ne: 'Cancelled' } } },
      { $group: { _id: null, revenue: { $sum: '$totalAmount' }, orders: { $sum: 1 } } }
    ]);
    const lastMonthRevenue = await Order.aggregate([
      { $match: { createdAt: { $gte: startOfLastMonth, $lte: endOfLastMonth }, orderStatus: { $ne: 'Cancelled' } } },
      { $group: { _id: null, revenue: { $sum: '$totalAmount' }, orders: { $sum: 1 } } }
    ]);

    // 3. Payment split
    const paymentSplit = await Order.aggregate([
      { $match: { orderStatus: { $ne: 'Cancelled' } } },
      {
        $group: {
          _id: '$paymentMethod',
          count: { $sum: 1 },
          revenue: { $sum: '$totalAmount' }
        }
      }
    ]);

    // 4. Daily sales for last 30 days
    const dailySales = await Order.aggregate([
      { $match: { createdAt: { $gte: thirtyDaysAgo }, orderStatus: { $ne: 'Cancelled' } } },
      {
        $group: {
          _id: {
            year: { $year: '$createdAt' },
            month: { $month: '$createdAt' },
            day: { $dayOfMonth: '$createdAt' }
          },
          revenue: { $sum: '$totalAmount' },
          orders: { $sum: 1 }
        }
      },
      { $sort: { '_id.year': 1, '_id.month': 1, '_id.day': 1 } }
    ]);

    // 5. Top products by revenue (from orderItems)
    const topProducts = await Order.aggregate([
      { $match: { orderStatus: { $ne: 'Cancelled' } } },
      { $unwind: '$orderItems' },
      {
        $group: {
          _id: { name: '$orderItems.name', productId: '$orderItems.productId' },
          unitsSold: { $sum: '$orderItems.quantity' },
          revenue: { $sum: { $multiply: ['$orderItems.price', '$orderItems.quantity'] } }
        }
      },
      { $sort: { revenue: -1 } },
      { $limit: 10 }
    ]);

    // 6. Top brands by revenue
    const topBrands = await Order.aggregate([
      { $match: { orderStatus: { $ne: 'Cancelled' } } },
      { $unwind: '$orderItems' },
      {
        $lookup: {
          from: 'products',
          let: { pId: '$orderItems.productId' },
          pipeline: [
            { $match: { $expr: { $or: [
              { $eq: ['$id', '$$pId'] },
              { $eq: [{ $toString: '$_id' }, '$$pId'] }
            ] } } },
            { $project: { brand: 1 } }
          ],
          as: 'productInfo'
        }
      },
      { $addFields: { brand: { $ifNull: [{ $arrayElemAt: ['$productInfo.brand', 0] }, 'Unknown'] } } },
      {
        $group: {
          _id: '$brand',
          unitsSold: { $sum: '$orderItems.quantity' },
          revenue: { $sum: { $multiply: ['$orderItems.price', '$orderItems.quantity'] } }
        }
      },
      { $sort: { revenue: -1 } },
      { $limit: 8 }
    ]);

    const stats = overallStats[0] || { totalRevenue: 0, totalOrders: 0, deliveredOrders: 0, pendingOrders: 0, shippedOrders: 0, cancelledOrders: 0 };
    const thisMonth = thisMonthRevenue[0] || { revenue: 0, orders: 0 };
    const lastMonth = lastMonthRevenue[0] || { revenue: 0, orders: 0 };
    const aov = stats.totalOrders > 0 ? Math.round(stats.totalRevenue / stats.totalOrders) : 0;

    return res.status(200).json({
      success: true,
      data: {
        totalRevenue: stats.totalRevenue,
        totalOrders: stats.totalOrders,
        deliveredOrders: stats.deliveredOrders,
        pendingOrders: stats.pendingOrders,
        shippedOrders: stats.shippedOrders,
        cancelledOrders: stats.cancelledOrders,
        aov,
        thisMonthRevenue: thisMonth.revenue,
        thisMonthOrders: thisMonth.orders,
        lastMonthRevenue: lastMonth.revenue,
        lastMonthOrders: lastMonth.orders,
        revenueGrowth: lastMonth.revenue > 0 ? Math.round(((thisMonth.revenue - lastMonth.revenue) / lastMonth.revenue) * 100) : null,
        paymentSplit,
        dailySales: dailySales.map((d) => ({
          date: `${d._id.year}-${String(d._id.month).padStart(2, '0')}-${String(d._id.day).padStart(2, '0')}`,
          revenue: d.revenue,
          orders: d.orders
        })),
        topProducts: topProducts.map((p) => ({
          name: p._id.name,
          productId: p._id.productId,
          unitsSold: p.unitsSold,
          revenue: p.revenue
        })),
        topBrands: topBrands.map((b) => ({
          brand: b._id,
          unitsSold: b.unitsSold,
          revenue: b.revenue
        }))
      }
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Update order fulfillment status, courier partner & tracking number (Admin)
// @route   PATCH /api/v1/orders/:id/status
// @access  Admin
export const updateOrderStatusAndTracking = async (req, res, next) => {
  try {
    const { orderStatus, courierPartner, trackingNumber } = req.body;
    const rawId = req.params.id;
    const isMongoId = mongoose.Types.ObjectId.isValid(rawId) && /^[0-9a-fA-F]{24}$/.test(String(rawId));
    const order = isMongoId
      ? await Order.findById(rawId)
      : await Order.findOne({ orderId: rawId });

    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    if (orderStatus) {
      order.orderStatus = orderStatus;
      if (orderStatus === 'Shipped' && !order.shippedAt) {
        order.shippedAt = new Date();
      }
      if (orderStatus === 'Delivered') {
        if (!order.deliveredAt) order.deliveredAt = new Date();
        order.isPaid = true;
        if (!order.paidAt) order.paidAt = new Date();
      }
    }

    if (courierPartner !== undefined) {
      order.courierPartner = courierPartner;
    }
    if (trackingNumber !== undefined) {
      order.trackingNumber = trackingNumber;
    }

    await order.save();

    return res.status(200).json({
      success: true,
      data: order,
      message: 'Order status & tracking updated successfully'
    });
  } catch (error) {
    next(error);
  }
};
